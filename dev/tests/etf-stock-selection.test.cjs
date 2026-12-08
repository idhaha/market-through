'use strict';
// 카드에서 ETF 고르기(2026-12-08 사용자 요청). ETF는 검색 · 등록 · 쏠림율에 들어가되,
// 공용 marketCache(순위 표의 ETF 제외)에는 들어가지 않는다. 순위 표 · 주문 쪽 시험은 etf-rank-order.test.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createConcentrationChartService } = require('../../concentration-chart');
process.env.KIWOOM_APPKEY = 'k'; process.env.KIWOOM_SECRETKEY = 's';

const LIST = [{ code: '005930', name: '삼성전자', marketCode: '0' }, { code: '069500', name: 'KODEX 200', marketCode: '8' },
    { code: '0043B0', name: 'TIGER 삼성전자채권', marketCode: '8' }, { code: '580000', name: '삼성 레버리지 ETN', marketCode: '60' }];
function make({ marketCache = {}, directoryFile = null, post } = {}) {
    const calls = [];
    const http = post || (async (url, body, config) => {
        const api = config.headers['api-id']; calls.push({ api, body });
        if (api === 'ka10099') return { data: { return_code: 0, list: body.mrkt_tp === '0' ? LIST : [] }, headers: {} };
        if (api === 'ka10100') return { data: { return_code: 0, marketCode: body.stk_cd === '580000' ? '60' : '8' }, headers: {} };
        const field = { ka10081: 'stk_dt_pole_chart_qry', ka20006: 'inds_dt_pole_qry' }[api];
        return { data: { return_code: 0, [field]: [{ dt: '20261207', cur_prc: '100', open_pric: '100', high_pric: '100', low_pric: '100', trde_qty: '1', trde_prica: api === 'ka10081' ? '5' : '100' }] }, headers: {} };
    });
    const service = createConcentrationChartService({ axios: { post: http }, marketCache, getAccessToken: async () => 'token', pause: async () => {}, directoryFile });
    return { service, calls, marketCache };
}

test('ETF는 검색 · 종목 확정에 나오고(ETN은 제외), 공용 marketCache에는 적지 않으며, 주문용 ETF 판정을 돌려준다', async () => {
    const { service, marketCache } = make();
    assert.deepEqual(await service.resolveStock('069500'), { code: '069500', name: 'KODEX 200', market: 'K', etf: true });
    assert.equal((await service.resolveStock('kodex200')).code, '069500');
    assert.deepEqual((await service.searchStocksReady('삼성')).map(row => row.code), ['005930', '0043B0'], '일반 종목이 먼저, ETN은 없다');
    assert.equal(await service.isEtf('069500'), true);
    assert.equal(await service.isEtf('005930'), false);
    assert.deepEqual(Object.keys(marketCache), ['005930'], '순위 표가 ETF를 코스피 종목으로 보지 않는다');
});

test('ETF 쏠림율은 코스피 지수와 비교한다(목록에서 알 때 · 목록 없이 ka10100으로 확인할 때)', async () => {
    for (const listed of [true, false]) {
        const { service, calls, marketCache } = make();
        if (listed) await service.resolveStock('069500');
        const result = await service.query({ code: '069500', mode: 'day' }, 'owner');
        assert.equal(result.market, 'K');
        assert.equal(calls.find(call => call.api === 'ka20006').body.inds_cd, '001');
        assert.equal(result.points[0].value, 5);
        assert.equal(marketCache['069500'], undefined);
        assert.equal(calls.some(call => call.api === 'ka10100'), !listed);
    }
    // 순위 표가 먼저 적어 둔 값(code 8)이 있어도 같다.
    const { service } = make({ marketCache: { '069500': { type: '?', code: '8' } } });
    assert.equal((await service.query({ code: '069500', mode: 'day' }, 'owner')).market, 'K');
    await assert.rejects(make().service.query({ code: '580000', mode: 'day' }, 'owner'), /시장구분/);
});

test('저장해 둔 목록으로 검색할 때도 ETF를 알아본다', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'stock-directory.json');
    await make({ directoryFile: file }).service.searchStocksReady('삼성');
    let asked = 0;
    const saved = make({ directoryFile: file, post: async (url, body, config) => {
        if (config.headers['api-id'] === 'ka10099') throw new Error('증권사 호출이 꺼져 있습니다');
        if (config.headers['api-id'] === 'ka10100') asked++;
        const field = { ka10081: 'stk_dt_pole_chart_qry', ka20006: 'inds_dt_pole_qry' }[config.headers['api-id']];
        return { data: { return_code: 0, [field]: [] }, headers: {} };
    } });
    assert.equal((await saved.service.resolveStock('069500')).etf, true);
    assert.equal((await saved.service.query({ code: '069500', mode: 'day' }, 'owner')).market, 'K');
    assert.equal(asked, 0);
});
