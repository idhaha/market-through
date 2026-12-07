'use strict';
// 진입 시험 3단계(미체결 취소 경로): 진입 1주 체결 → 상한 근처 매도 지정가를 직접 걸어 미체결로 두고 → 청산 감시(미체결 취소 켬)가 그 주문을 취소한 뒤 매도하는지 확인.
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('node:fs'), path = require('node:path'), axios = require('axios');
const { createShortStopLoss } = require('../short-stoploss-service');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const CODE = '004980', root = path.join(__dirname, '..');
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
const outDir = path.join(root, 'outputs', `entry-live-test-${day}`);
const stamp = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 23);
const log = (m, d) => { const l = `[${stamp()}] ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`; console.log(l); fs.appendFileSync(path.join(outDir, 'log.txt'), l + '\n'); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(), file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => log('토큰: ' + m) });
const dir = path.join(outDir, 'state-cancel'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
const svc = createShortStopLoss({ side: 'spot', directory: dir, http: axios, getToken: token.get, rejectToken: token.reject, enabled: () => true, entryEnabled: () => true, openDate: () => null, log: m => log('svc: ' + m), realtime: null });
const st = () => svc._state();
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
async function raw(endpoint, api, body) {
    const r = await axios.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await token.get(), 'api-id': api }, timeout: 15000, validateStatus: () => true });
    return r.data;
}
(async () => {
    svc.start(); await wait(4000);
    const snap0 = svc.snapshot(); if (snap0.lotsError || (snap0.lots || []).some(l => String(l.code).replace(/^A/, '') === CODE)) { log('잔고 오류 또는 성신양회 보유 — 중단', snap0.lotsError); return process.exit(1); }
    const q = await svc.entryQuote(CODE); log('시세', q);
    const e = await svc.create({ entry: true, code: CODE, entryBase: 'price', entryOp: 'le', entryCmp: 'price', entryPrice: String(Math.ceil(q.price * 1.02 / 5) * 5), entryQtyMode: 'shares', entryQtyValue: 1, entryTicks: 10, entryUntil: today,
        stopOn: true, stopMode: 'pct', stopPct: 3, stopBasis: 'avg', profitOn: false, ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 100, cancelPending: true });
    for (let i = 0; i < 40; i++) { await wait(2000); const en = st().entries.find(x => x.id === e.id); if (['체결완료', '실패', '만료'].includes(en.status)) { log('진입 결과', { s: en.status, n: en.note }); break; } }
    await wait(3000);
    const w = st().watches[0]; if (!w) { log('청산 감시 없음 — 보유 확인 필요'); return process.exit(1); }
    // 직접 매도 지정가(상한 근처, 안 체결됨)
    const sellPx = Math.floor(q.price * 1.25 / 10) * 10;
    const o = await raw('ordr', 'kt10001', { dmst_stex_tp: 'KRX', stk_cd: CODE, ord_qty: '1', ord_uv: String(sellPx), trde_tp: '0', cond_uv: '' }); log('직접 매도 지정가 접수', { px: sellPx, no: o.ord_no, msg: o.return_msg });
    await wait(2500);
    const trig = Math.ceil(q.price * 1.03 / 5) * 5;
    try { await svc.update(w.id, { lotKey: w.lotKey, stopOn: true, stopMode: 'price', trigger: trig, profitOn: false, ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 100, allLots: false, cancelPending: true }); log('조건 수정', { trig }); } catch (x) { log('조건 수정 오류', x.message); }
    let last = '';
    for (let i = 0; i < 60; i++) {
        await wait(2000); const x = st().watches.find(v => v.id === w.id); const s = JSON.stringify({ s: x.status, n: x.note, o: (x.orders || []).map(v => ({ no: v.ordNo, st: v.status, q: v.qty, f: v.filled, p: v.price })) });
        if (s !== last) { log('청산 상태', JSON.parse(s)); last = s; } if (['체결완료', '실패', '만료', '완료'].includes(x.status)) break;
    }
    await wait(3000); log('최종 잔고 행', (svc.snapshot().lots || []).map(l => ({ code: l.code, qty: l.qty })));
    log('청산 이벤트', (st().watches.find(v => v.id === w.id).log || []).filter(v => /취소|주문|결과/.test(v.kind)).map(v => v.kind + ': ' + v.text));
    svc.stop(); setTimeout(() => process.exit(0), 500);
})().catch(e => { log('오류 ' + (e.stack || e.message)); process.exit(2); });
