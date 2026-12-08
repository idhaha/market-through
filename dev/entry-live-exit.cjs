'use strict';
// 진입 시험 2단계: 진입으로 생긴 청산 감시를 즉시 조건(손절가를 현재가 위로)으로 고쳐 실제 매도 → 잔고에서 사라지는지 확인.
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('node:fs'), path = require('node:path'), axios = require('axios');
const { createShortStopLoss } = require('../short-stoploss-service');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const root = path.join(__dirname, '..');
// 계좌: --acct 28(기본값, 로컬 가능) | main(기본 계좌 — 서버와 같은 토큰 파일을 쓰도록 오라클에서만 실행한다. 로컬에서 새 토큰을 받으면 오라클 토큰이 끊긴다).
const acct = process.argv.includes('--acct') ? process.argv[process.argv.indexOf('--acct') + 1] : '28';
if (!['28', 'main'].includes(acct)) { console.error('--acct는 28 또는 main입니다'); process.exit(1); }
if (acct === 'main' && process.platform === 'win32') { console.error('기본 계좌 시험은 오라클에서만 실행합니다'); process.exit(1); }
const suffix = acct === 'main' ? '' : '_' + acct;
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
const outDir = path.join(root, 'outputs', `entry-live-test-${day}${acct === 'main' ? '-main' : ''}${process.argv.includes('--base') ? '-' + process.argv[process.argv.indexOf('--base') + 1] : ''}`);
const stamp = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 23);
const log = (m, d) => { const l = `[${stamp()}] ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`; console.log(l); fs.appendFileSync(path.join(outDir, 'log.txt'), l + '\n'); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const token = createKiwoomKeyToken({ appKey: (process.env['KIWOOM_APPKEY' + suffix] || '').trim(), secretKey: (process.env['KIWOOM_SECRETKEY' + suffix] || '').trim(), file: path.join(root, 'data', 'kiwoom-token', acct === 'main' ? 'token.json' : `token-${acct}.json`), http: axios, log: m => log('토큰: ' + m) });
const svc = createShortStopLoss({ side: 'spot', directory: path.join(outDir, 'state'), http: require('./entry-live-record.cjs')(axios, outDir), getToken: token.get, rejectToken: token.reject, enabled: () => true, entryEnabled: () => false, openDate: () => null, log: m => log('svc: ' + m), realtime: null });
const st = () => svc._state();
(async () => {
    svc.start(); await wait(4000);
    const w = st().watches[0]; if (!w) { log('청산 감시 없음'); return process.exit(1); }
    log('청산 감시', { id: w.id, status: w.status, label: w.stopOn && w.trigger });
    const q = await svc.entryQuote('004980'); log('시세', q);
    // NXT 프리마켓에서는 q.price(KRX)가 전일 값이라 NXT 가격이 그보다 올라 있어도 바로 팔리게 여유를 크게 둔다.
    const trig = Math.ceil(q.price * (process.argv.includes('nxt') ? 1.15 : 1.03) / 5) * 5;
    try { const r = await svc.update(w.id, { lotKey: w.lotKey, stopOn: true, stopMode: 'price', trigger: trig, profitOn: false, ticks: 10, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: 100, allLots: false, cancelPending: true }); log('조건 수정', { status: r.status, trigger: trig }); }
    catch (e) { log('조건 수정 오류', e.message); }
    let last = '';
    for (let i = 0; i < 90; i++) {
        await wait(2000);
        const x = st().watches.find(v => v.id === w.id); if (!x) { log('청산 감시가 목록에서 사라짐(잔고를 확인)'); break; } const s = JSON.stringify({ s: x.status, n: x.note, o: (x.orders || []).map(o => ({ no: o.ordNo, st: o.status, q: o.qty, f: o.filled, p: o.price })) });
        if (s !== last) { log('청산 상태', JSON.parse(s)); last = s; }
        if (['체결완료', '실패', '만료', '완료'].includes(x.status)) break;
    }
    await wait(3000); const sn = svc.snapshot(); log('최종 잔고 행', (sn.lots || []).map(l => ({ code: l.code, qty: l.qty })));
    log('청산 이벤트', (st().watches.find(v => v.id === w.id)?.log || []).slice(-8));
    svc.stop(); setTimeout(() => process.exit(0), 500);
})().catch(e => { log('오류 ' + (e.stack || e.message)); process.exit(2); });
