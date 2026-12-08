'use strict';
// NXT · KRX 시가 관찰(2026-12-08 사용자 요청 "nxt시가와 krx시가는 이번주에 계속 관찰해"). 조회만 하고 주문은 없다. 28 계좌 키(로컬).
// 사용: node dev/open-observe-week.cjs night   → 06:55까지 10분마다 NXT 값(전날 값이 언제 비워지는지)
//       node dev/open-observe-week.cjs morning → 07:00~08:05 NXT, 08:30~09:02 KRX, 09:05에 1분봉 첫 봉
//       node dev/open-observe-week.cjs once    → 한 번만(점검용)
// 결과: outputs/open-observe-<아침 날짜>/measure.jsonl (ka10001 응답 전체와 ka10080 첫 봉). 빈 응답 · 오류도 그대로 적는다.
const path = require('node:path'), fs = require('node:fs');
const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const axios = require('axios');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');

const mode = process.argv[2] || 'once';
const CODES = ['004980', '005930', '000660'];
const kst = (t = Date.now()) => new Date(t + 9 * 3600000).toISOString();
// 밤에 시작하면 다음 날 아침의 관찰이다.
const morning = kst(Date.now() + (Number(kst().slice(11, 13)) >= 12 ? 86400000 : 0)).slice(0, 10);
const at = (clock, day = morning) => Date.parse(`${day}T${clock}+09:00`);
const out = path.join(root, 'outputs', `open-observe-${morning.replace(/-/g, '')}`);
fs.mkdirSync(out, { recursive: true });
const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(),
    file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => console.log('토큰: ' + m) });
const wait = ms => new Promise(r => setTimeout(r, ms));
const record = row => fs.appendFileSync(path.join(out, 'measure.jsonl'), JSON.stringify({ at: kst().slice(11, 23), ...row }) + '\n');

async function call(endpoint, api, body) {
    const used = await token.get();
    const response = await axios.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { timeout: 8000,
        headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + used, 'api-id': api } });
    const data = response.data || {};
    if (/\[8005\s*:/.test(String(data.return_msg || ''))) token.reject(used);
    return data;
}
async function quotes(suffix) {
    for (const code of CODES) {
        try { record({ tr: 'ka10001', code: code + suffix, data: await call('stkinfo', 'ka10001', { stk_cd: code + suffix }) }); }
        catch (error) { record({ tr: 'ka10001', code: code + suffix, error: String(error.message).slice(0, 100) }); }
        await wait(300);
    }
}
async function firstBars() {
    const day = morning.replace(/-/g, '');
    for (const suffix of ['_NX', '']) for (const code of CODES) {
        try {
            const data = await call('chart', 'ka10080', { stk_cd: code + suffix, tic_scope: '1', upd_stkpc_tp: '1' });
            const rows = (data.stk_min_pole_chart_qry || []).filter(row => String(row.cntr_tm).startsWith(day));
            record({ tr: 'ka10080', code: code + suffix, rows: rows.length, first: rows.slice(-3).reverse() });
        } catch (error) { record({ tr: 'ka10080', code: code + suffix, error: String(error.message).slice(0, 100) }); }
        await wait(500);
    }
}
// until까지 gap 간격으로 되풀이한다. 이미 지난 구간은 건너뛴다.
async function every(until, gap, work) {
    while (Date.now() < until) {
        const started = Date.now();
        await work();
        await wait(Math.max(0, Math.min(until, started + gap) - Date.now()));
    }
}
const sleepUntil = async t => { while (Date.now() < t) await wait(Math.min(30000, t - Date.now())); };

(async () => {
    console.log(kst().slice(0, 19), '관찰 시작', mode, morning);
    if (mode === 'night') await every(at('06:55:00'), 600000, () => quotes('_NX'));
    else if (mode === 'morning') {
        await sleepUntil(at('07:00:00'));
        await every(at('07:50:00'), 600000, () => quotes('_NX'));
        await every(at('07:59:30'), 15000, () => quotes('_NX'));
        await every(at('08:05:00'), 2000, () => quotes('_NX'));
        await sleepUntil(at('08:30:00'));
        await every(at('08:59:30'), 30000, () => quotes(''));
        // 결과 폴더에 slow-krx 파일이 있으면 09:00 앞뒤를 5초 간격으로 늦춘다(같은 28 키로 진입 시험을 하는 날).
        await every(at('09:01:30'), fs.existsSync(path.join(out, 'slow-krx')) ? 5000 : 1000, () => quotes(''));
        await sleepUntil(at('09:05:00'));
        await firstBars();
    } else { await quotes('_NX'); await quotes(''); await firstBars(); }
    console.log(kst().slice(0, 19), '관찰 끝', mode);
})().catch(error => { console.error('실패: ' + error.message); process.exit(1); });
