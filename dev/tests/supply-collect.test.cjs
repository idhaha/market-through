'use strict';
// 등록 종목 야간 수집(supply-collect.js): 장중 · 밤 · 새벽 · 주말 시계, 계속 저장 먼저, 재시도 한도.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSupplyCollector } = require('../../supply-collect');

const at = text => Date.parse(text + '+09:00');
const openDate = day => ![0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
function make(clock, overrides = {}) {
    const calls = [];
    const state = { clock: at(clock) };
    // sessionDay: 거래일 09:00부터 오늘, 그 전 · 휴장일은 직전 거래일(strength-service와 같은 규칙).
    const key = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
    const sessionDay = () => {
        if (new Date(state.clock + 9 * 3600000).getUTCHours() >= 9 && openDate(key(state.clock))) return key(state.clock);
        for (let i = 1; ; i++) if (openDate(key(state.clock - i * 86400000))) return key(state.clock - i * 86400000);
    };
    const collector = createSupplyCollector({ now: () => state.clock, openDate, stocks: () => [{ code: '111111' }, { code: '222222', keep: true }],
        strength: { sessionDay, collect: async (code, day) => { calls.push(['strength', code, day]); return 'saved'; } },
        candles: async (code, day) => { calls.push(['candles', code, day]); return 'saved'; }, ...overrides });
    return { collector, calls, state };
}

test('장중에는 아무것도 받지 않는다', async () => {
    for (const clock of ['2026-12-07T08:30:00', '2026-12-07T10:00:00', '2026-12-07T20:00:00']) {
        const { collector, calls } = make(clock); await collector.tick();
        assert.deepEqual(calls, [], clock);
    }
});

test('밤 20:05부터 그날 체결강도를 계속 저장 종목부터 받고 같은 날은 다시 받지 않는다', async () => {
    const { collector, calls } = make('2026-12-07T20:05:00');
    await collector.tick(); await collector.tick();
    assert.deepEqual(calls, [['strength', '222222', '2026-12-07'], ['strength', '111111', '2026-12-07']]);
});

test('새벽에는 보관 기간(7거래일) 지난날 분봉과 직전 거래일 체결강도를, 주말 낮에는 금요일 체결강도를 받는다', async () => {
    const dawn = make('2026-12-08T00:30:00'); await dawn.collector.tick();
    // 12/8 새벽: 12/8을 포함한 7거래일의 지난날 6일을 새 날부터(2026-12-08 사용자 요청: 지난 7일 쏠림율)
    const days = ['20261207', '20261204', '20261203', '20261202', '20261201', '20261130'];
    assert.deepEqual(dawn.calls.filter(c => c[0] === 'candles').map(c => c[2]), days.flatMap(day => [day, day]));
    assert.deepEqual(dawn.calls.filter(c => c[0] === 'candles').slice(0, 2).map(c => c[1]), ['222222', '111111'], '계속 저장 종목 먼저');
    const unknown = make('2026-12-08T00:30:00', { openDate: day => day === '2026-12-07' ? true : null }); await unknown.collector.tick();
    assert.deepEqual([...new Set(unknown.calls.filter(c => c[0] === 'candles').map(c => c[2]))], ['20261207'], '달력을 모르면 직전 거래일만');
    assert.deepEqual(dawn.calls.filter(c => c[0] === 'strength').map(c => c[2]), ['2026-12-07', '2026-12-07']);
    const saturday = make('2026-12-05T13:00:00'); await saturday.collector.tick();
    assert.deepEqual(saturday.calls.map(c => [c[0], c[2]]), [['strength', '2026-12-04'], ['strength', '2026-12-04']]);
});

test('달력을 모르는 날로는 체결강도를 저장하지 않는다', async () => {
    const { collector, calls } = make('2026-12-07T21:00:00', { openDate: () => null });
    await collector.tick(); assert.deepEqual(calls, []);
});

test('체결강도는 여러 번 실패해도 포기하지 않고 10분 뒤 다시 받는다', async () => {
    let count = 0;
    const run = make('2026-12-07T21:00:00', { stocks: () => [{ code: '111111' }], strength: { sessionDay: () => '2026-12-07', collect: async () => ++count <= 4 ? 'failed' : 'saved' } });
    await run.collector.tick(); await run.collector.tick();
    assert.equal(count, 1, '10분 안에는 다시 부르지 않는다');
    for (let i = 0; i < 6; i++) { run.state.clock += 11 * 60000; await run.collector.tick(); }
    assert.equal(count, 5, '다섯 번째에 저장하고 끝난다');
});

test('키움 분봉 실패는 세 번까지만 다시 하고, 중간에 중단되면 그 바퀴를 멈췄다가 이어 간다', async () => {
    let count = 0;
    const failing = make('2026-12-08T00:30:00', { stocks: () => [{ code: '111111' }], candles: async () => { count++; return 'failed'; } });
    for (let i = 0; i < 6; i++) await failing.collector.tick();
    assert.equal(count, 18, '날마다 세 번(보관 기간 지난날 6일)');
    const seen = [];
    const aborted = make('2026-12-07T21:00:00', { strength: { sessionDay: () => '2026-12-07', collect: async code => { seen.push(code); return seen.length === 1 ? 'aborted' : 'saved'; } } });
    await aborted.collector.tick(); assert.deepEqual(seen, ['222222']);
    await aborted.collector.tick(); assert.deepEqual(seen, ['222222', '222222', '111111']);
});

// ---- 일봉(멀티 트래킹 이평선, 2026-12-09)
function withDaily(clock, overrides = {}) {
    const got = [];
    const run = make(clock, { daily: async (code, day) => { got.push([code, day]); return 'saved'; }, ...overrides });
    return { ...run, got };
}

test('일봉은 장중에도 등록 종목마다 직전 거래일까지를 한 번 받고, 새로 등록한 종목은 다음 점검에서 받는다', async () => {
    const list = [{ code: '111111' }, { code: '222222', keep: true }];
    const { collector, got, calls, state } = withDaily('2026-12-07T10:00:00', { stocks: () => list });
    await collector.tick(); await collector.tick();
    assert.deepEqual(got, [['222222', '20261204'], ['111111', '20261204']]);
    list.push({ code: '333333' }); await collector.tick();
    assert.deepEqual(got.slice(2), [['333333', '20261204']], '새 종목만');
    assert.deepEqual(calls, [], '장중에 분봉 · 체결강도는 받지 않는다');
    state.clock = at('2026-12-08T10:00:00'); await collector.tick();
    assert.deepEqual(got.slice(3).map(row => row[1]), ['20261207', '20261207', '20261207'], '다음 거래일에 한 번씩 더');
});

test('일봉은 장 시작 무렵(07:50~09:10)과 자정 직후 1분에는 받지 않는다', async () => {
    for (const [clock, count] of [['2026-12-07T00:00:30', 0], ['2026-12-07T00:01:10', 2], ['2026-12-07T07:49:00', 2], ['2026-12-07T07:50:00', 0], ['2026-12-07T09:09:00', 0], ['2026-12-07T09:10:00', 2], ['2026-12-05T13:00:00', 2]]) {
        const { collector, got } = withDaily(clock); await collector.tick();
        assert.equal(got.length, count, clock);
    }
});

test('일봉은 분봉 · 체결강도 수집이 끝난 뒤에 받는다(새벽 · 밤)', async () => {
    for (const clock of ['2026-12-08T00:30:00', '2026-12-07T21:00:00']) {
        const order = [];
        const slow = name => async () => { await new Promise(resolve => setTimeout(resolve, 2)); order.push(name); return 'saved'; };
        const { collector } = make(clock, { candles: slow('candles'), daily: async () => { order.push('daily'); return 'saved'; },
            strength: { sessionDay: () => '2026-12-07', collect: slow('strength') } });
        await collector.tick();
        assert.deepEqual(order.slice(-2), ['daily', 'daily'], clock + ' ' + order.join(','));
        assert.equal(order.indexOf('daily'), order.length - 2, clock);
    }
});
