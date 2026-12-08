'use strict';
// 진입 시험 뒤 안전 확인(2026-12-08): 시험 대상 서비스와 따로, 시험 계좌에 성신양회 시험 주문(1주)이 남았으면 취소하고 잔고를 적는다.
// 계좌: --acct 28(기본값) | main(오라클에서만). 004980 · 주문수량 1주만 대상이다. 다른 종목 · 계좌 · 수량의 주문은 건드리지 않고, 남은 보유 주식은 팔지 않는다.
const path = require('node:path');
const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const axios = require('axios');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');
const CODE = '004980';
const acct = process.argv.includes('--acct') ? process.argv[process.argv.indexOf('--acct') + 1] : '28';
if (!['28', 'main'].includes(acct)) { console.error('--acct는 28 또는 main입니다'); process.exit(1); }
if (acct === 'main' && process.platform === 'win32') { console.error('기본 계좌는 오라클에서만 확인합니다'); process.exit(1); }
const suffix = acct === 'main' ? '' : '_' + acct;
const token = createKiwoomKeyToken({ appKey: (process.env['KIWOOM_APPKEY' + suffix] || '').trim(), secretKey: (process.env['KIWOOM_SECRETKEY' + suffix] || '').trim(),
    file: path.join(root, 'data', 'kiwoom-token', acct === 'main' ? 'token.json' : 'token-28.json'), http: axios, log: m => console.log('토큰: ' + m) });
const wait = ms => new Promise(r => setTimeout(r, ms));
const stamp = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 19);
const log = (...words) => console.log(`[${stamp()}] 안전 확인:`, ...words);

async function post(endpoint, api, body) {
    await wait(700);
    const response = await axios.post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { timeout: 8000,
        headers: { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await token.get(), 'api-id': api } });
    const data = response.data || {};
    if (Number(data.return_code) !== 0) throw new Error(`${api} ${data.return_code} ${data.return_msg}`);
    return data;
}
async function openOrders() {
    const data = await post('acnt', 'ka10075', { all_stk_tp: '1', trde_tp: '0', stk_cd: CODE, stex_tp: '0' });
    if (!Array.isArray(data.oso)) throw new Error('ka10075 응답에 미체결 목록이 없습니다');
    return data.oso.filter(row => String(row.stk_cd).includes(CODE) && Number(row.oso_qty) > 0);
}

(async () => {
    const found = await openOrders();
    log('미체결', found.length + '건', JSON.stringify(found.map(row => ({ no: row.ord_no, qty: row.ord_qty, left: row.oso_qty, price: row.ord_pric, kind: row.io_tp_nm, at: row.tm }))));
    for (const row of found) {
        if (Number(row.ord_qty) !== 1) { log('1주가 아닌 주문은 건드리지 않습니다', row.ord_no); continue; }
        const exchange = ['KRX', 'NXT', 'SOR'].includes(row.stex_tp_txt) ? row.stex_tp_txt : 'SOR';
        try { const done = await post('ordr', 'kt10003', { dmst_stex_tp: exchange, orig_ord_no: row.ord_no, stk_cd: CODE, cncl_qty: '0' }); log('취소', row.ord_no, done.return_msg); }
        catch (error) { log('취소 실패 — 직접 확인이 필요합니다', row.ord_no, error.message); }
    }
    if (found.length) { await wait(3000); log('취소 뒤 미체결', (await openOrders()).length + '건'); }
    const balance = await post('acnt', 'kt00018', { qry_tp: '1', dmst_stex_tp: 'KRX' });
    log('성신양회 잔고', JSON.stringify((balance.acnt_evlt_remn_indv_tot || []).filter(row => String(row.stk_cd).includes(CODE)).map(row => Number(row.rmnd_qty))));
})().catch(error => { log('실패 — 직접 확인이 필요합니다', error.message); process.exit(1); });
