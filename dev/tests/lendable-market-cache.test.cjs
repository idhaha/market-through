'use strict';
// 2026-12-30: 대주가능 목록의 시장구분 보정(Step 4.5)이 ETF(코드 8 등)를 갱신마다 ka10100으로 다시 묻던 것을 막는다.
// 서버 파일에서 그 구간만 잘라 가짜 키움 · 캐시로 돌린다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isStockCode } = require('../../market-cache-store');

const server = fs.readFileSync(process.env.SERVER_FILE || path.join(__dirname, '..', '..', 'server.js'), 'utf8');
const start = server.indexOf('let marketLookupCount = 0;');
const end = server.indexOf('console.log(`Step 4.5:', start);
assert.ok(start > 0 && end > start, '시험 구간을 찾지 못함');
const body = server.slice(start, end);
const run = new Function('efriendStocks', 'marketCache', 'axios', 'isStockCode', 'resolveKiwoomMarketType', 'fileLog', 'accessToken',
    `return (async () => { ${body}; return marketLookupCount; })();`);

function kiwoom(codes) {
    const calls = [];
    return { calls, post: async (url, { stk_cd }) => { calls.push(stk_cd); return { data: { marketCode: codes[stk_cd] ?? '' } }; } };
}
const resolve = (info, fallback) => fallback;
const stocks = () => [{ pdno: '005930' }, { pdno: '498400' }, { pdno: '035720' }];

test('ETF(코드 8)도 한 번 알아내면 다시 묻지 않고, 코스피 · 코스닥 표시는 그대로다', async () => {
    const cache = {}; const api = kiwoom({ '005930': '0', '498400': '8', '035720': '10' });
    const first = stocks();
    await run(first, cache, api, isStockCode, resolve, () => {}, 't');
    assert.equal(api.calls.length, 3, '처음에는 세 종목 모두 묻는다');
    assert.equal(first[0].mkt_type, 'K'); assert.equal(first[2].mkt_type, 'Q'); assert.equal(first[1].mkt_type, undefined, 'ETF는 코스피 · 코스닥 표시를 달지 않는다');
    assert.equal(cache['498400'].code, '8');
    const second = stocks();
    await run(second, cache, api, isStockCode, resolve, () => {}, 't');
    assert.equal(api.calls.length, 3, '두 번째 갱신에는 키움을 다시 부르지 않는다');
    assert.equal(second[0].mkt_type, 'K'); assert.equal(second[2].mkt_type, 'Q'); assert.equal(second[1].mkt_type, undefined);
});

test('키움이 코드를 주지 않은 실패는 저장하지 않고 다음에 다시 묻는다', async () => {
    const cache = {}; const api = kiwoom({});
    await run([{ pdno: '005930' }], cache, api, isStockCode, resolve, () => {}, 't');
    await run([{ pdno: '005930' }], cache, api, isStockCode, resolve, () => {}, 't');
    assert.equal(api.calls.length, 2); assert.equal(cache['005930'], undefined);
});
