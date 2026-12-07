'use strict';
// NXT 시가 관찰(2026-12-08, 조회만 · 주문 없음): 전날 값이 언제까지 남고 언제 비워지는지 적는다. 28 계좌 키(로컬).
// 사용: node dev/nxt-open-observe.cjs          → 지금 한 번
//       node dev/nxt-open-observe.cjs 07:50   → 그 시각까지 30초마다
// 결과: outputs/nxt-open-observe-<날짜>/measure.jsonl (ka10001 _NX 응답 전체). 07:50부터의 값은 dev/entry-live-test.cjs --base nxt가 적는다.
const path = require('node:path'), fs = require('node:fs');
const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const axios = require('axios');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const kst = () => new Date(Date.now() + 9 * 3600000).toISOString();
const day = kst().slice(0, 10), until = process.argv[2] ? Date.parse(`${day}T${process.argv[2]}:00+09:00`) : 0;
const out = path.join(root, 'outputs', `nxt-open-observe-${day.replace(/-/g, '')}`);
fs.mkdirSync(out, { recursive: true });
const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(),
    file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => console.log('토큰: ' + m) });
const wait = ms => new Promise(r => setTimeout(r, ms));
async function once() {
    for (const code of ['004980', '005930', '000660']) {
        let record;
        try {
            const used = await token.get();
            const response = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: code + '_NX' }, { timeout: 8000,
                headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + used, 'api-id': 'ka10001' } });
            const data = response.data || {};
            if (/\[8005\s*:/.test(String(data.return_msg || ''))) token.reject(used);
            record = { code, data };
            console.log(kst().slice(11, 19), code, `rc=${data.return_code} open=${data.open_pric} cur=${data.cur_prc} volume=${data.trde_qty} base=${data.base_pric} exp=${data.exp_cntr_pric}`);
        } catch (error) { record = { code, error: String(error.message).slice(0, 100) }; console.log(kst().slice(11, 19), code, '조회 실패', record.error); }
        fs.appendFileSync(path.join(out, 'measure.jsonl'), JSON.stringify({ at: kst().slice(11, 23), ...record }) + '\n');
        await wait(400);
    }
}
(async () => {
    do { await once(); if (Date.now() >= until) break; await wait(Math.min(30000, Math.max(0, until - Date.now()))); } while (Date.now() < until);
})().catch(error => { console.error('실패: ' + error.message); process.exit(1); });
