'use strict';
// 진입 시험 4단계(진입 유효기간 종료 취소): entry-live-cancel.cjs가 남긴 미체결 매수 주문을, 시계를 오늘 20:01로 당긴 서비스가 취소하는지 확인한다.
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('node:fs'), path = require('node:path'), axios = require('axios');
const { createShortStopLoss } = require('../short-stoploss-service');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const root = path.join(__dirname, '..');
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
const outDir = path.join(root, 'outputs', `entry-live-test-${day}`);
const stamp = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 23);
const log = (m, d) => { const l = `[${stamp()}] ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`; console.log(l); fs.appendFileSync(path.join(outDir, 'log.txt'), l + '\n'); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(), file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => log('토큰: ' + m) });
const t0 = new Date(Date.now() + 9 * 3600000); const target = Date.UTC(t0.getUTCFullYear(), t0.getUTCMonth(), t0.getUTCDate(), 20, 1, 0) - 9 * 3600000; const shift = target - Date.now();
const svc = createShortStopLoss({ side: 'spot', directory: path.join(outDir, 'state-cancel'), http: axios, getToken: token.get, rejectToken: token.reject, enabled: () => true, entryEnabled: () => true, openDate: () => null, now: () => Date.now() + shift, log: m => log('svc: ' + m), realtime: null });
const st = () => svc._state();
(async () => {
    svc.start();
    let last = '';
    for (let i = 0; i < 30; i++) {
        await wait(2000); const e = st().entries[0]; const s = JSON.stringify({ s: e.status, n: e.note, o: e.orders.map(o => ({ st: o.state, f: o.filled })) });
        if (s !== last) { log('진입 상태', JSON.parse(s)); last = s; }
        if (!['진입 중'].includes(e.status)) break;
    }
    log('진입 이벤트', st().entries[0].log.slice(-4).map(v => v.kind + ': ' + v.text));
    svc.stop(); setTimeout(() => process.exit(0), 500);
})().catch(e => { log('오류 ' + (e.stack || e.message)); process.exit(2); });
