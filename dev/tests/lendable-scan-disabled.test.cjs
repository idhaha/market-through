// 대주 건별 스캔을 끈 상태(LENDABLE_SCAN 꺼짐, 2026-12-07): 일괄 100건만 받고, 건별 조회는 하지 않으며, 5분에 한 번만 갱신하고,
// 상태에 disabled가 실려 화면이 영구 로딩으로 가지 않는다.
const assert = require('node:assert/strict');
const { createLendableService, createLendableViewCache } = require('../../lendable-stocks');
const config = { domain: 'https://test.invalid', appkey: 'test', appsecret: 'test', getToken: async () => 'token' };
const row = (code, qty) => ({ pdno: code, trad_psbl_qty2: String(qty) });
(async () => {
    let clock = 1000, qty = 5, failBulk = false;
    const calls = [];
    const http = { get: async (url, options) => {
        calls.push(options.params.PDNO);
        if (failBulk) throw Error('bulk down');
        return { data: { rt_cd: '0', output1: Array.from({ length: 100 }, (_, i) => row(String(i).padStart(6, '0'), qty)) } };
    } };
    let on = false;
    const all = Array.from({ length: 300 }, (_, i) => String(i).padStart(6, '0'));
    const service = createLendableService({ http, now: () => clock, loadCodes: async () => all, scanEnabled: () => on,
        sleep: () => new Promise(resolve => setImmediate(resolve)) });

    let stocks = await service.getStocks(config);
    await service.waitForIdle();
    assert.equal(stocks.length, 100, '꺼진 상태는 일괄 100건만 보인다');
    assert.deepEqual(calls, [''], '건별 조회(종목코드 있는 호출)가 없다');
    const status = service.getStatus();
    assert.equal(status.disabled, true);
    assert.equal(status.running, false);
    assert.ok(status.completedAt, '완료 시각이 있어 화면이 로딩에 머물지 않는다');
    assert.equal(status.errors, 0);

    qty = 9; clock += 4 * 60000;
    stocks = await service.getStocks(config); await service.waitForIdle();
    assert.equal(calls.length, 1, '5분 안에는 다시 조회하지 않는다');
    assert.equal(stocks[0].trad_psbl_qty2, '5');
    clock += 61000;
    stocks = await service.getStocks(config); await service.waitForIdle();
    assert.equal(calls.length, 2, '5분이 지나면 일괄 조회를 한 번 더 한다');
    assert.equal(stocks[0].trad_psbl_qty2, '9');
    assert.equal(calls.filter(code => code !== '').length, 0, '여전히 건별 조회 없음');

    // 일괄 조회가 실패하면 낡은 목록을 지우지 않고 60초 뒤 다시 시도한다.
    failBulk = true; clock += 301000;
    stocks = await service.getStocks(config); await service.waitForIdle();
    assert.equal(stocks.length, 100, '실패해도 직전 목록 유지');
    const failedCalls = calls.length;
    await service.getStocks(config); await service.waitForIdle();
    assert.equal(calls.length, failedCalls, '실패 뒤 60초 안에는 다시 부르지 않는다');
    clock += 61000; failBulk = false;
    await service.getStocks(config); await service.waitForIdle();
    assert.equal(calls.length, failedCalls + 1);

    // 켠 상태는 예전처럼 건별 스캔을 돌고 disabled가 아니다.
    clock += 400000; on = true; calls.length = 0;
    const scanning = await service.getStocks(config); await service.waitForIdle();
    assert.equal(service.getStatus().disabled, false);
    assert.ok(calls.some(code => code !== ''), '켜면 건별 조회를 한다');
    assert.ok(scanning.length >= 100);

    // 뷰 캐시는 disabled 상태에서도 완료 시각이 있으면 현재가 보강을 한다(영구 로딩 아님).
    const view = createLendableViewCache({ now: () => clock, ttl: 30000, wait: 50 });
    let enriched = 0;
    const result = await view({ key: 'k', stocks: [row('000001', 1)], scan: { disabled: true, completedAt: clock, running: false, errors: 0 },
        enrich: async items => { enriched++; items[0].stck_prpr = '100'; } });
    assert.equal(enriched, 1);
    assert.equal(result[0].stck_prpr, '100');
    console.log('lendable-scan-disabled ok');
})().catch(error => { console.error(error); process.exit(1); });
