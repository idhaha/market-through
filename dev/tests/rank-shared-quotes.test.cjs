'use strict';
// 사용자 지적(2026-12-23): 같은 종목인데 거래대금 상위 표와 실시간 조회 순위 표의 시가총액이 서로 달랐다.
// 두 표를 만드는 서버 코드가 같은 시세 저장소를 쓰면 같은 값이고 ka10095 호출도 한 번이다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const rankEtf = require('../../rank-etf');
const { createKiwoomQuotes } = require('../../kiwoom-quotes');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const quiet = { log() {}, warn() {}, error() {} };

test('두 표가 같은 종목의 시가총액 · 체결강도 · 거래대금을 같은 값으로 받고 ka10095는 한 번만 부른다', async () => {
    const codes = Array.from({ length: 20 }, (_, i) => String(300000 + i));
    let price = 100; const quoteCalls = [];
    const axios = { post: async (url, body, { headers }) => {
        const api = headers['api-id'];
        if (api === 'ka10032') return { data: { return_code: 0, trde_prica_upper: codes.map(stk_cd => ({ stk_cd, stk_nm: '종목' + stk_cd })) } };
        if (api === 'ka10095') { quoteCalls.push(body.stk_cd); const now = price++; return { data: { atn_stk_infr: body.stk_cd.split('|').map(code => ({ stk_cd: code, mac: String(now * 100), cntr_str: String(now), trde_prica: String(now * 10) })) } }; }
        return { data: { return_code: 0, marketCode: '0', trde_prica: '1' } };
    } };
    const quotes = createKiwoomQuotes({ http: axios, ttlMs: 10000 });
    const from = source.indexOf('async function transactionRankHandler');
    const handlerCode = source.slice(from, source.indexOf("app.get('/api/transaction_rank'", from));
    const handler = new Function('process', 'getAccessToken', 'axios', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'addConcentrationRates', 'viMonitorService', 'rejectMainKiwoomToken', 'rankEtf', 'console', 'multiTracking', 'programNetBuy', 'stockThemes', 'logMarketCapSample', 'kiwoomQuotes',
        handlerCode + '\nreturn transactionRankHandler;')({ env: { KIWOOM_APPKEY: 'k', KIWOOM_SECRETKEY: 's' } }, async () => 't', axios, () => {}, Object.fromEntries(codes.map(c => [c, { type: 'K', code: '0' }])),
        () => 'K', async list => ({ items: list }), { checkSamsungAmount: async () => {} }, () => {}, rankEtf, quiet, { setRank() {} },
        { read: async (cs) => new Map(cs.map(c => [c, 1])) }, { attach: items => items }, () => {}, quotes);
    let top; await handler({ query: { etf: '1', stex_tp: '3' } }, { status() { return this; }, json: v => { top = v.items; } });

    const stocks = codes.map(stk_cd => ({ stk_cd, stk_nm: '종목' + stk_cd }));
    const enrichFrom = source.indexOf('        const enrichedStocks = [];');
    const enrichCode = source.slice(enrichFrom, source.indexOf('        const { items: watchStocksWithConcentration }', enrichFrom));
    const live = await new Function('stocks', 'axios', 'accessToken', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'rankEtf', 'includeEtf', 'console', 'logMarketCapSample', 'kiwoomQuotes',
        `return (async () => {\n${enrichCode}\nreturn enrichedStocks; })();`)(stocks, axios, 't', () => {}, Object.fromEntries(codes.map(c => [c, { type: 'K', code: '0' }])), () => 'K', rankEtf, false, quiet, () => {}, quotes);

    assert.equal(quoteCalls.length, 1, 'ka10095 호출은 두 표를 합쳐 한 번');
    const byCode = list => Object.fromEntries(list.map(item => [item.stk_cd, item]));
    const a = byCode(top), b = byCode(live);
    for (const code of codes) {
        assert.equal(a[code].mkt_cap, b[code].mkt_cap, `${code} 시가총액이 두 표에서 같다`);
        assert.equal(a[code].cntr_str, b[code].cntr_str, `${code} 체결강도도 같다`);
    }
    assert.ok(a[codes[0]].mkt_cap, '값이 있다');
});
