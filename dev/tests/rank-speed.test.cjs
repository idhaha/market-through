'use strict';
// 순위표 속도(2026-12-08 사용자 지적): 캐시만 보는 종목은 기다리지 않고, 실시간 조회 순위의 거래대금은 ka10095 한 번으로 받는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const rankEtf = require('../../rank-etf');
const { createKiwoomQuotes } = require('../../kiwoom-quotes');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
const quiet = { log() {}, warn() {}, error() {} };

test('거래대금 상위: 시장구분을 모두 아는 두 번째 조회는 후보 수만큼 기다리지 않는다', async () => {
    const from = source.indexOf('async function transactionRankHandler');
    const code = source.slice(from, source.indexOf("app.get('/api/transaction_rank'", from));
    const items = Array.from({ length: 60 }, (_, i) => ({ stk_cd: String(100000 + i), stk_nm: (i % 2 ? 'KODEX ' : '종목') + i }));
    let basics = 0; const batches = [], programCalls = [];
    const axios = { post: async (url, body, { headers }) => headers['api-id'] === 'ka10032' ? { data: { return_code: 0, trde_prica_upper: items } }
        // 체결강도 일괄 조회(ka10095): 표의 종목만, 고른 거래소의 코드로 한 번.
        : headers['api-id'] === 'ka10095' ? (batches.push(body.stk_cd.split('|')), { data: { atn_stk_infr: batches.at(-1).map(code => ({ stk_cd: code, cntr_str: '123.45', mac: '5000' })) } })
        : (basics++, { data: { return_code: 0, marketCode: Number(body.stk_cd) % 2 ? '8' : '0' } }) };
    const capSamples = [];
    const handler = new Function('process', 'getAccessToken', 'axios', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'addConcentrationRates', 'viMonitorService', 'rejectMainKiwoomToken', 'rankEtf', 'console', 'multiTracking', 'programNetBuy', 'stockThemes', 'logMarketCapSample', 'kiwoomQuotes',
        code + '\nreturn transactionRankHandler;')({ env: { KIWOOM_APPKEY: 'k', KIWOOM_SECRETKEY: 's' } }, async () => 't', axios, () => {}, {},
        () => 'K', async list => ({ items: list }), { checkSamsungAmount: async () => {} }, () => {}, rankEtf, quiet, { setRank() {} },
        { read: async (codes, token, suffix) => { programCalls.push(suffix); return new Map(codes.map(code => [code, 4321])); } },
        { attach: items => items }, row => { capSamples.push(row.mac); }, createKiwoomQuotes({ http: axios, ttlMs: 0 }));
    let last; const run = async (query = {}) => { let out; const started = Date.now(); await handler({ query: { etf: '1', ...query } }, { status() { return this; }, json: v => { out = v; } }); last = out.items; return [out.items.length, Date.now() - started]; };
    await run();
    const asked = basics, [count, ms] = await run();
    assert.equal(count, 20); assert.equal(basics, asked, '캐시를 쓴다'); assert.ok(ms < 500, `${ms}ms`);
    assert.equal(batches.length, 2, '조회마다 ka10095 한 번'); assert.equal(batches[1].length, 20);
    for (const [stex_tp, suffix] of [['1', ''], ['2', '_NX'], ['3', '_AL']]) {
        await run({ stex_tp });
        assert.ok(batches.at(-1).every(code => code === code.slice(0, 6) + suffix), `stex_tp ${stex_tp}`);
        assert.ok(last.every(item => item.cntr_str === '123.45'));
        assert.ok(capSamples.length > 0 && capSamples.every(value => value === '5000'), '시가총액 표본 기록 함수가 ka10095 행마다 불린다');
        assert.ok(last.every(item => item.mkt_cap === '5000'), '시가총액(mac)이 같은 ka10095 응답에서 붙는다');
        assert.ok(last.every(item => item.prm_netprps_amt === 4321) && programCalls.at(-1) === suffix, '프로그램 순매수도 같은 거래소 꼬리로 받는다');
    }
});

async function enrich(batchRows) {
    const from = source.indexOf('        const enrichedStocks = [];');
    const code = source.slice(from, source.indexOf('        const { items: watchStocksWithConcentration }', from));
    const stocks = Array.from({ length: 20 }, (_, i) => ({ stk_cd: String(200000 + i), stk_nm: '종목' + i }));
    const calls = [];
    const axios = { post: async (url, body, { headers }) => {
        const api = headers['api-id']; calls.push(api);
        if (api === 'ka10095') { if (!batchRows) throw new Error('끊김'); return { data: { atn_stk_infr: batchRows(stocks) } }; }
        return { data: api === 'ka10007' ? { trde_prica: '7' } : { marketCode: '0' } };
    } };
    const marketCache = Object.fromEntries(stocks.map(s => [s.stk_cd, { type: 'K', code: '0' }]));
    const started = Date.now();
    const result = await new Function('stocks', 'axios', 'accessToken', 'fileLog', 'marketCache', 'resolveKiwoomMarketType', 'rankEtf', 'includeEtf', 'console', 'logMarketCapSample', 'kiwoomQuotes',
        `return (async () => {\n${code}\nreturn enrichedStocks; })();`)(stocks, axios, 't', () => {}, marketCache, () => 'K', rankEtf, false, quiet, () => {}, createKiwoomQuotes({ http: axios, ttlMs: 0 }));
    return { result, calls, ms: Date.now() - started };
}

test('실시간 조회 순위: 거래대금은 ka10095 한 번 · 빠진 종목만 ka10007', async () => {
    const all = await enrich(stocks => stocks.map((s, i) => ({ stk_cd: s.stk_cd + '_AL', trde_prica: String(1000 + i), cntr_str: String(100 + i), mac: String(7000 + i) })));
    assert.deepEqual(all.calls, ['ka10095']);
    assert.deepEqual([all.result[0].mkt_cap, all.result[19].mkt_cap], ['7000', '7019'], '실시간 조회 순위에도 시가총액이 붙는다');
    assert.deepEqual([all.result.length, all.result[0].trde_amt, all.result[19].trde_amt], [20, 1000, 1019]);
    assert.deepEqual([all.result[0].cntr_str, all.result[19].cntr_str], ['100', '119']);
    assert.ok(all.ms < 500, `${all.ms}ms`);
    const part = await enrich(stocks => stocks.slice(0, 19).map(s => ({ stk_cd: s.stk_cd + '_AL', trde_prica: '5' })));
    assert.deepEqual(part.calls, ['ka10095', 'ka10007']);
    assert.equal(part.result[19].trde_amt, 7);
    const none = await enrich(null);
    assert.equal(none.calls.filter(api => api === 'ka10007').length, 20, '일괄이 실패하면 예전처럼 개별 조회');
});
