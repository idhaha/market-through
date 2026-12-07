'use strict';
// 키움 체결강도 장중 시험 (2026-12-08 예약). 조회만 하고 주문은 내지 않는다.
// 확인할 것
//   ① 장중에 ka10095 한 번으로 80종목이 다 오는지, 분마다 값이 바뀌는지, 응답 시간 · 한도 오류(1700 · 1701)
//   ② ka10095 값과 ka10046의 같은 분 값이 맞는지, 방금 끝난 분이 ka10046에 언제 들어오는지
//   ③ 장 시작 전 ka10046 · ka10095가 언제 새 날 자료로 바뀌는지(07:50 · 08:05 · 08:35 · 08:55)
//   ④ 15:20~15:31 단일가 구간, ka10047 오늘 행의 장중 갱신
// 키: 28 계좌 앱키. 로컬에서 기본 앱키 토큰을 새로 받으면 오라클의 기본 키 토큰(VI · 화면 조회)이 무효가 될 수 있어서다.
// Usage: node dev/strength-intraday-probe.cjs run <YYYY-MM-DD> [--delete-task 작업이름]
//        node dev/strength-intraday-probe.cjs dry
const fs = require('node:fs'), path = require('node:path');
const { execFile } = require('node:child_process');
const root = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const axios = require('axios');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');

const mode = process.argv[2] || 'dry';
const day = mode === 'run' ? process.argv[3] : new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) { console.error('날짜가 필요합니다'); process.exit(1); }
const deleteTask = process.argv.includes('--delete-task') ? process.argv[process.argv.indexOf('--delete-task') + 1] : '';
const out = path.join(root, 'outputs', 'strength-intraday', mode === 'run' ? day : 'dry');
fs.mkdirSync(out, { recursive: true });
const CHECK = ['005930', '086520', '004980'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clock = (t = Date.now()) => new Date(t + 9 * 3600000).toISOString().slice(11, 19);
const at = hms => Date.parse(`${day}T${hms}+09:00`);
const log = msg => { const line = `${clock()} ${msg}`; console.log(line); fs.appendFileSync(path.join(out, 'log.txt'), line + '\n'); };
const save = record => fs.appendFileSync(path.join(out, 'raw.jsonl'), JSON.stringify({ at: clock(), ...record }) + '\n');

let reissues = 0, calls = 0, fails = 0;
const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(),
    file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => log('토큰: ' + m) });

async function call(endpoint, api, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
        await sleep(350);
        const started = Date.now(); calls++;
        try {
            const used = await token.get();
            const r = await axios.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { timeout: 10000, validateStatus: () => true,
                headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + used, 'api-id': api, 'cont-yn': 'N', 'next-key': '' } });
            const message = String(r.data?.return_msg || '');
            // 토큰 거부는 시험 전체에서 두 번까지만 새로 받는다(서버와 번갈아 무효화하지 않게).
            if (/\[8005\s*:/.test(message) && reissues < 2) { reissues++; log(`${api} 토큰 거부(8005) → 새로 받음 ${reissues}/2`); token.reject(used); continue; }
            const ok = r.status === 200 && Number(r.data?.return_code ?? 0) === 0;
            if (!ok) { fails++; log(`${api} 실패: HTTP ${r.status} 코드 ${r.data?.return_code} ${message.slice(0, 100)}`); }
            return { ok, data: r.data || {}, ms: Date.now() - started, sentAt: clock(started) };
        } catch (error) { fails++; log(`${api} 요청 실패: ${String(error.message).slice(0, 100)}`); return { ok: false, data: {}, ms: Date.now() - started, sentAt: clock(started) }; }
    }
    return { ok: false, data: {}, ms: 0, sentAt: clock() };
}

let codes = [...CHECK];
async function loadCodes() {
    const r = await call('stkinfo', 'ka10099', { mrkt_tp: '0' });
    const liquid = ['000660', '373220', '207940', '005380', '000270', '068270', '035420', '105560', '055550', '012330', '005490', '028260', '035720', '051910', '006400', '032830', '086790', '003670', '066570'];
    const listed = (r.data.list || []).map(x => String(x.code || '').trim()).filter(c => /^[0-9]{5}0$/.test(c));
    codes = [...new Set([...CHECK, ...liquid, ...listed])].slice(0, 80);
    log(`묶음 종목 ${codes.length}개 준비`);
}

let previous = new Map();
async function batch() {
    const r = await call('stkinfo', 'ka10095', { stk_cd: codes.join('|') });
    const list = r.data.atn_stk_infr || [];
    const rows = list.map(x => [String(x.stk_cd || '').slice(0, 6), x.cntr_str, x.cntr_tm ?? x.tm, x.trde_qty, x.cur_prc]);
    const changed = rows.filter(([code, value, tm]) => previous.get(code) !== `${value}|${tm}`).length;
    previous = new Map(rows.map(([code, value, tm]) => [code, `${value}|${tm}`]));
    const pick = CHECK.map(c => { const row = rows.find(x => x[0] === c); return row ? `${c}=${row[1]}@${row[2]}` : `${c}=-`; }).join(' ');
    log(`ka10095 ${codes.length}종목 요청 → ${list.length}행 · 값 있음 ${rows.filter(x => String(x[1] ?? '').trim()).length} · 바뀜 ${changed} · ${r.ms}ms · ${pick}`);
    save({ tr: 'ka10095', sentAt: r.sentAt, ms: r.ms, ok: r.ok, rows });
}
async function minutes(label) {
    for (const code of CHECK) {
        const r = await call('mrkcond', 'ka10046', { stk_cd: code });
        const rows = (r.data.cntr_str_tm || []).map(x => [x.cntr_tm, x.cntr_str, x.acc_trde_qty]);
        log(`ka10046 ${code} (${label}): ${rows.length}행 · 첫 ${rows[0]?.join('/')} · 끝 ${rows.at(-1)?.[0]}`);
        save({ tr: 'ka10046', code, label, sentAt: r.sentAt, rows });
    }
}
async function daily(label) {
    const r = await call('mrkcond', 'ka10047', { stk_cd: '005930' });
    const rows = (r.data.cntr_str_daly || []).slice(0, 3).map(x => [x.dt, x.cntr_str, x.acc_trde_qty]);
    log(`ka10047 005930 (${label}): ${rows.map(x => x.join('/')).join(' | ')}`);
    save({ tr: 'ka10047', label, sentAt: r.sentAt, rows });
}

function plan() {
    const jobs = [];
    const add = (hms, name, run) => jobs.push({ at: at(hms), name, run });
    for (const hms of ['07:50:00', '08:05:00', '08:35:00', '08:55:00']) add(hms, '장 전 ' + hms, async () => { await minutes('장 전 ' + hms.slice(0, 5)); await batch(); await daily('장 전 ' + hms.slice(0, 5)); });
    // 매분 55초에 80종목 한 번(09:00~15:31).
    for (let m = 540; m <= 931; m++) add(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:55`, '묶음', batch);
    // 분 경계 직후(05초): 방금 끝난 분이 ka10046에 들어왔는지.
    for (const hm of ['09:01', '09:02', '09:10', '09:20', '10:30', '13:00', '15:15', '15:22', '15:28', '15:31', '15:35']) add(hm + ':05', '분봉 ' + hm, () => minutes(hm));
    for (const hm of ['09:10', '12:00', '15:33']) add(hm + ':30', '일별 ' + hm, () => daily(hm));
    return jobs.sort((a, b) => a.at - b.at);
}

(async () => {
    log(`시험 시작(${mode}) · 28 계좌 키`);
    try {
        await loadCodes();
        if (mode !== 'run') { await batch(); await minutes('dry'); await daily('dry'); }
        else {
            for (const job of plan()) {
                const wait = job.at - Date.now();
                if (wait < -20000) continue;       // 지난 항목은 건너뛴다(PC가 늦게 켜진 경우)
                if (wait > 0) await sleep(wait);
                try { await job.run(); } catch (error) { log(`${job.name} 오류: ${String(error.message).slice(0, 100)}`); }
            }
        }
    } catch (error) { log('중단: ' + error.message); process.exitCode = 1; }
    log(`시험 끝 · 호출 ${calls} · 실패 ${fails} · 토큰 재발급 ${reissues}`);
    if (deleteTask && /^MarketThrough-[\w-]+$/.test(deleteTask)) execFile('schtasks', ['/Delete', '/TN', deleteTask, '/F'], error => log(error ? '작업 삭제 실패: ' + error.message : '예약 작업 삭제: ' + deleteTask));
})();
