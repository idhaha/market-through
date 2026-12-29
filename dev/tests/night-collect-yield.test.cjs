'use strict';
// 밤 수집 겹침 방지(2026-12-29): 실제 supply-collect.js(체결강도 · 쏠림율 분봉 · 일봉)와 amount-max-collect.js를 서버처럼 이어
// 등록 종목 수집이 도는 동안 거래대금 최고값 수집이 증권사를 부르지 않고 양보하는지, 끝나면 이어 받는지 본다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSupplyCollector } = require('../../supply-collect');
const { createAmountMaxCollector } = require('../../amount-max-collect');
const { createWatchlistMinutes } = require('../../watchlist-minutes');

const at = text => Date.parse(text + '+09:00');
const openDate = day => ![0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
const key = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);

function build(clockText) {
    const state = { clock: at(clockText) }, order = [], logs = [];
    let release; const gate = new Promise(resolve => { release = resolve; });
    const sessionDay = () => key(state.clock);
    const supply = createSupplyCollector({ now: () => state.clock, openDate, stocks: () => [{ code: '111111' }],
        strength: { sessionDay, collect: async () => { order.push('strength:start'); await gate; order.push('strength:end'); return 'saved'; } },
        candles: async () => 'saved', log: () => {} });
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'ny-')), openDate });
    minutes.touchMembers('20261229', ['000001']);
    const amount = createAmountMaxCollector({ minutes, openDate, now: () => state.clock, busy: () => supply.busy(), log: message => logs.push(message),
        fetchRows: async (code, day) => { order.push(`amount:${day}`); return [{ cntr_tm: day + '100000', cur_prc: '1000', trde_qty: '10' }]; } });
    return { supply, amount, order, logs, release, state };
}

test('체결강도 수집이 도는 동안 거래대금 최고값 수집은 한 번도 부르지 않고 양보하고, 끝난 뒤 다음 주기에 이어 받는다', async () => {
    const { supply, amount, order, logs, release } = build('2026-12-29T20:15:00');
    const running = supply.tick();                       // 20:05 이후 체결강도 수집 시작(풀어 주기 전까지 끝나지 않는다)
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(supply.busy(), true);
    await amount.tick(); await amount.tick();
    assert.deepEqual(order, ['strength:start'], '수집이 도는 동안 증권사 호출 없음');
    assert.equal(logs.filter(message => message.includes('양보')).length, 1, '양보 로그는 한 번만');
    release(); await running;
    assert.equal(supply.busy(), false);
    await amount.tick();
    assert.ok(order.filter(item => item.startsWith('amount:')).length > 0, '끝난 뒤에는 이어 받는다');
    assert.ok(order.indexOf('strength:end') < order.findIndex(item => item.startsWith('amount:')), '체결강도가 끝난 뒤에야 시작');
    assert.ok(logs.some(message => message.includes('이어 받습니다')));
});
