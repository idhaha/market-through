'use strict';
// 조건 진입 실계좌 시험 (2026-12-07, 사용자 허락): 28 계좌 · 성신양회 004980 현금 1주. 로컬 실행, 웹소켓 없이 조회 · 주문만(오라클과 겹치지 않음).
// 흐름: 보유 없음 확인 → 현재가 조건 진입 등록(1주) → 접수 · 체결 감시 → 청산 감시(즉시 조건) → 실제 매도 → 잔고에 없음 확인. 결과 outputs/entry-live-test-<날짜>/log.txt
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env'), quiet: true });
process.env.ENTRY_ORDER = 'on';
const fs = require('node:fs'), path = require('node:path'), axios = require('axios');
const { createShortStopLoss } = require('../short-stoploss-service');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const CODE = '004980';
// 계좌: --acct 28(기본값, 로컬 가능) | main(기본 계좌 — 서버와 같은 토큰 파일을 쓰도록 오라클에서만 실행한다. 로컬에서 새 토큰을 받으면 오라클 토큰이 끊긴다).
const acct = process.argv.includes('--acct') ? process.argv[process.argv.indexOf('--acct') + 1] : '28';
if (!['28', 'main'].includes(acct)) { console.error('--acct는 28 또는 main입니다'); process.exit(1); }
if (acct === 'main' && process.platform === 'win32') { console.error('기본 계좌 시험은 오라클에서만 실행합니다'); process.exit(1); }
const suffix = acct === 'main' ? '' : '_' + acct;
// --base open: KRX 시가 조건(08:55 전에 실행해야 하며 09:05까지 기다린다). 없으면 현재가 조건(3분).
const baseArg = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : '';
const openBase = baseArg === 'open';
// --base nxt: 07:50~08:00에 실행(07:50 예약). NXT 시가 조건(전일종가 +10% 이하, 화면에서는 아직 잠긴 항목)으로 판정 · NXT 주문(08:20까지). 함께 NXT 시세 값이 언제 바뀌는지 measure.jsonl에 적는다.
const nxtBase = baseArg === 'nxt';
const root = path.join(__dirname, '..');
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
const outDir = path.join(root, 'outputs', `entry-live-test-${day}${acct === 'main' ? '-main' : ''}${baseArg ? '-' + baseArg : ''}`); fs.mkdirSync(outDir, { recursive: true });
const stamp = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 23);
const log = (m, d) => { const l = `[${stamp()}] ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`; console.log(l); fs.appendFileSync(path.join(outDir, 'log.txt'), l + '\n'); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const token = createKiwoomKeyToken({ appKey: (process.env['KIWOOM_APPKEY' + suffix] || '').trim(), secretKey: (process.env['KIWOOM_SECRETKEY' + suffix] || '').trim(),
    file: path.join(root, 'data', 'kiwoom-token', acct === 'main' ? 'token.json' : `token-${acct}.json`), http: axios, log: m => log('토큰: ' + m) });
const dir = path.join(outDir, 'state'); fs.mkdirSync(dir, { recursive: true });
const svc = createShortStopLoss({ side: 'spot', directory: dir, http: require('./entry-live-record.cjs')(axios, outDir), getToken: token.get, rejectToken: token.reject, enabled: () => true, entryEnabled: () => true, nxtOpenEnabled: () => nxtBase,
    openDate: () => null, log: m => log('svc: ' + m), realtime: null });
const st = () => svc._state();
let measuring = null;
(async () => {
    log('시험 시작', { 계좌: acct, 조건: openBase ? 'KRX 시가' : nxtBase ? 'NXT 시가' : '현재가' });
    if (st().entries.length) { log('이 폴더에 이전 진입 기록이 있어 중단(같은 날 다시 시험하려면 state 폴더를 옮긴다)'); return end(1); }
    if (nxtBase) measuring = measureNxt();
    svc.start(); await wait(4000);
    let snap = svc.snapshot(); log('잔고 행', (snap.lots || []).map(l => ({ code: l.code, kind: l.kind, qty: l.qty, able: l.able })));
    if (snap.lotsError) { log('잔고 조회 오류, 중단', snap.lotsError); return end(1); }
    if ((snap.lots || []).some(l => String(l.code).replace(/^A/, '') === CODE)) { log('성신양회가 이미 보유 중 — 중단'); return end(1); }
    const q = await svc.entryQuote(CODE).catch(e => ({ error: e.message })); log('시세', q);
    const cur = Number(q.cur || q.price || 0); if (!(cur > 0)) { log('현재가를 못 읽음 — 중단'); return end(1); }
    const e = await svc.create({ entry: true, code: CODE, ...(openBase ? { entryBase: 'open', entryOp: 'le', entryCmp: 'prev', entryPct: '10' } : nxtBase ? { entryBase: 'nxtopen', entryOp: 'le', entryCmp: 'prev', entryPct: '10' } : { entryBase: 'price', entryOp: 'le', entryCmp: 'price', entryPrice: String(Math.ceil(cur * 1.02 / 5) * 5) }), entryQtyMode: 'shares', entryQtyValue: 1, entryTicks: 2, entryUntil: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
        stopOn: true, stopMode: 'pct', stopPct: 3, stopBasis: 'avg', profitOn: false, ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 100, cancelPending: true });
    log('진입 등록', { id: e.id, status: e.status, threshold: e.threshold });
    let last = '';
    const todayAt = hm => Date.parse(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) + `T${hm}:00+09:00`);
    const deadline = openBase ? todayAt('09:05') : nxtBase ? todayAt('08:20') : Date.now() + 180000;
    while (Date.now() < deadline) {
        await wait(2000);
        const en = st().entries.find(x => x.id === e.id); const s = JSON.stringify({ s: en.status, n: en.note, o: (en.orders || []).map(o => ({ no: o.ordNo, st: o.status, q: o.qty, f: o.filled, p: o.price })) });
        if (s !== last) { log('진입 상태', JSON.parse(s)); last = s; }
        if (['체결완료', '실패', '만료', '확인 필요'].includes(en.status)) break;
    }
    // 시간 안에 안 끝난 매수 주문은 남기지 않는다: 유효기간을 지난 날로 돌려 서비스가 남은 수량을 취소하게 한다.
    const left = st().entries.find(x => x.id === e.id);
    if (left.status === '진입 중') {
        log('시간 안에 체결되지 않아 남은 매수 주문을 취소합니다'); left.until = '2000-01-01';
        for (let i = 0; i < 30 && left.status === '진입 중'; i++) await wait(2000);
        log('취소 뒤 상태', { s: left.status, n: left.note });
    }
    await wait(3000);
    log('진입 이벤트', st().entries.find(x => x.id === e.id).log.slice(-8));
    end(left.status === '체결완료' ? 0 : 3);
})().catch(e => { log('오류 ' + (e.stack || e.message)); end(2); });
// NXT 시가 측정: 08:05까지 2초마다 NXT 시세(ka10001 _NX) 응답 전체를 적고(조회만), 끝에 NXT 1분봉의 오늘 첫 봉들을 적는다.
// 확인할 것(KRX와 같은 문제가 있는지): 첫 체결 전에 거래량 · 시가에 값이 있는지, 전날 값이 남는지, open_pric이 첫 체결가와 같은 순간에 생기는지.
async function measureNxt() {
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), until = Date.parse(today + 'T08:05:00+09:00');
    const write = record => fs.appendFileSync(path.join(outDir, 'measure.jsonl'), JSON.stringify({ at: stamp(), ...record }) + '\n');
    const ask = async (endpoint, api, body) => (await axios.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { timeout: 5000, headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await token.get(), 'api-id': api } })).data || {};
    const codes = [CODE, '005930', '000660'];
    while (Date.now() < until) {
        for (const code of codes) {
            try { write({ tr: 'ka10001', code, data: await ask('stkinfo', 'ka10001', { stk_cd: code + '_NX' }) }); }
            catch (error) { log('NXT 측정 조회 실패', String(error.message).slice(0, 80)); }
            await wait(300);
        }
        await wait(1100);
    }
    for (const code of codes) {
        try {
            const data = await ask('chart', 'ka10080', { stk_cd: code + '_NX', tic_scope: '1', upd_stkpc_tp: '1' });
            const rows = (data.stk_min_pole_chart_qry || []).filter(r => String(r.cntr_tm || '').startsWith(today.replace(/-/g, '')));
            write({ tr: 'ka10080', code, rc: data.return_code, rows: rows.slice(-8) });
        } catch (error) { log('NXT 분봉 조회 실패', String(error.message).slice(0, 80)); }
        await wait(500);
    }
}
function end(code) { try { svc.stop(); } catch {} void Promise.resolve(measuring).catch(() => {}).then(() => setTimeout(() => process.exit(code), 500)); }
