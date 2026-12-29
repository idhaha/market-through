'use strict';
// 거래대금 돌파용 앞선 날의 분봉 최고 거래대금 밤 수집(2026-12-29, amount-max-collect.js): 장이 끝난 뒤에만, 최근 20거래일을 한 번에 채우고, 있는 날은 다시 받지 않는다.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const { createAmountMaxCollector } = require('../../amount-max-collect');

const holiday = date => date === '2026-12-25' ? false : [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay()) ? false : true;
const make = (nowText, { fail = () => false, rowsOf = () => [{ cntr_tm: '20261224100000', cur_prc: '1000', trde_qty: '5000' }] } = {}) => {
    const clock = { t: Date.parse(nowText) }, calls = [];
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'amx-')), openDate: holiday });
    minutes.touchMembers('20261229', ['000001', '000002']);
    const collector = createAmountMaxCollector({ minutes, openDate: holiday, now: () => clock.t, log: () => {},
        fetchRows: async (code, day) => { calls.push([code, day]); if (fail(code, day, calls.length)) throw new Error('429'); return rowsOf(code, day); } });
    return { collector, minutes, calls, clock };
};

test('수집 시간: 장중 · 20:09에는 부르지 않고, 20:10부터 다음 거래일 07:50 전까지(휴장일은 하루 종일) 돈다', async () => {
    for (const [nowText, runs] of [['2026-12-29T10:00:00+09:00', false], ['2026-12-29T20:09:00+09:00', false], ['2026-12-29T08:00:00+09:00', false], ['2026-12-29T20:10:00+09:00', true], ['2026-12-29T23:50:00+09:00', true],
        ['2026-12-30T07:49:00+09:00', true], ['2026-12-30T07:50:00+09:00', false], ['2026-12-27T11:00:00+09:00', true]]) {
        const { collector, calls } = make(nowText);
        await collector.tick();
        assert.equal(calls.length > 0, runs, nowText);
    }
});

test('처음에는 표에 보인 종목마다 최근 20거래일을 최근 날부터 한 번에 채우고(오늘은 마감 뒤에만), 두 번째 바퀴는 아무것도 받지 않는다', async () => {
    const { collector, minutes, calls, clock } = make('2026-12-29T20:15:00+09:00');
    assert.equal(collector.days().length, 20);
    assert.deepEqual(collector.days().slice(0, 4), ['20261229', '20261228', '20261224', '20261223'], '12/25 휴장 · 12/26~27 주말은 센 날에서 빠진다');
    await collector.tick();
    assert.equal(calls.length, 40, '2종목 × 20거래일');
    assert.deepEqual(calls.slice(0, 4), [['000001', '20261229'], ['000002', '20261229'], ['000001', '20261228'], ['000002', '20261228']], '모든 종목이 최근 날부터');
    assert.deepEqual(minutes.maxima('20261224')['000001'], [5, 5, 5, 5, 5], '1000원 × 5000주 = 500만원');
    await collector.tick();
    assert.equal(calls.length, 40, '이미 있는 날은 다시 받지 않는다');
    // 다음 날 밤에는 새 하루만(종목당 1번) 받는다
    clock.t = Date.parse('2026-12-30T20:15:00+09:00');
    await collector.tick();
    assert.equal(calls.length, 42);
    assert.deepEqual(calls.slice(-2), [['000001', '20261230'], ['000002', '20261230']]);
});

test('마감 전(20:10 전)에는 오늘 하루를 채우지 않는다', async () => {
    const { collector, calls } = make('2026-12-30T02:00:00+09:00');
    assert.equal(collector.days()[0], '20261229', '새벽에는 어제까지');
    await collector.tick();
    assert.ok(calls.every(([, day]) => day <= '20261229'));
});

test('받지 못한 날은 10분 뒤 다시 시도하고, 한 종목의 실패가 다른 종목 · 날을 막지 않는다', async () => {
    const { collector, minutes, calls, clock } = make('2026-12-29T20:15:00+09:00', { fail: (code, day) => code === '000002' && day === '20261229' });
    await collector.tick();
    assert.equal(minutes.hasMaxima('20261229', '000001'), true); assert.equal(minutes.hasMaxima('20261229', '000002'), false);
    assert.equal(minutes.hasMaxima('20261228', '000002'), true, '다른 날은 계속 받았다');
    const attempts = calls.filter(([code, day]) => code === '000002' && day === '20261229').length;
    await collector.tick(); assert.equal(calls.filter(([code, day]) => code === '000002' && day === '20261229').length, attempts, '10분 안에는 다시 받지 않는다');
    clock.t += 11 * 60000;
    await collector.tick(); assert.equal(calls.filter(([code, day]) => code === '000002' && day === '20261229').length, attempts + 1, '10분 뒤 재시도');
});

test('행이 하나도 없는 날(거래정지 · 빈 응답)은 세 번 확인한 뒤에 0으로 남기고 더 받지 않는다', async () => {
    const { collector, minutes, calls, clock } = make('2026-12-29T20:15:00+09:00', { rowsOf: (code, day) => code === '000002' && day === '20261224' ? [] : [{ cntr_tm: day + '100000', cur_prc: '1000', trde_qty: '5000' }] });
    const count = () => calls.filter(([code, day]) => code === '000002' && day === '20261224').length;
    await collector.tick(); assert.equal(count(), 1); assert.equal(minutes.hasMaxima('20261224', '000002'), false);
    clock.t += 11 * 60000; await collector.tick(); assert.equal(count(), 2); assert.equal(minutes.hasMaxima('20261224', '000002'), false);
    clock.t += 11 * 60000; await collector.tick(); assert.equal(count(), 3); assert.deepEqual(minutes.maxima('20261224')['000002'], [0, 0, 0, 0, 0]);
    clock.t += 11 * 60000; await collector.tick(); assert.equal(count(), 3, '남긴 뒤에는 다시 받지 않는다');
});

test('돌다가 수집 시간(07:50)이 지나면 멈추고, 다음 시간대에 남은 날부터 이어 간다', async () => {
    const { collector, minutes, calls, clock } = make('2026-12-30T07:49:00+09:00');
    const original = calls.push.bind(calls);
    calls.push = entry => { const n = original(entry); if (n === 3) clock.t = Date.parse('2026-12-30T07:51:00+09:00'); return n; };
    await collector.tick();
    assert.equal(calls.length, 3, '07:50이 지난 뒤에는 더 받지 않는다');
    clock.t = Date.parse('2026-12-30T20:15:00+09:00');
    await collector.tick();
    assert.ok(calls.length > 3);
    assert.equal(minutes.hasMaxima('20261229', '000001'), true);
});

test('같은 때 tick을 여러 번 불러도 한 바퀴만 돈다', async () => {
    const { collector, calls } = make('2026-12-29T20:15:00+09:00');
    await Promise.all([collector.tick(), collector.tick(), collector.tick()]);
    assert.equal(calls.length, 40);
});

test('등록 종목 수집(체결강도 · 쏠림율 분봉)이 도는 동안에는 호출하지 않고 양보하며, 끝난 뒤 다음 주기에 이어 받는다', async () => {
    let busy = true;
    const clock = { t: Date.parse('2026-12-29T20:30:00+09:00') }, calls = [];
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'amx-')), openDate: holiday });
    minutes.touchMembers('20261229', ['000001']);
    const collector = createAmountMaxCollector({ minutes, openDate: holiday, now: () => clock.t, log: () => {}, busy: () => busy,
        fetchRows: async (code, day) => { calls.push([code, day]); return [{ cntr_tm: '20261224100000', cur_prc: '1000', trde_qty: '5000' }]; } });
    await collector.tick();
    assert.equal(calls.length, 0, '수집이 도는 동안은 한 번도 부르지 않는다');
    busy = false;
    await collector.tick();
    assert.equal(calls.length, 20, '끝난 뒤에는 20거래일을 이어 받는다');
});

test('지금 한 번 채우기(force)는 장중 · 수집 시간 밖에도 돌지만, 오늘은 마감 전이라 빼고 등록 종목 수집이 돌면 그때도 양보한다', async () => {
    const { collector, calls } = make('2026-12-29T10:00:00+09:00');
    await collector.tick();
    assert.equal(calls.length, 0, '장중에는 평소 주기로 돌지 않는다');
    await collector.tick({ force: true });
    assert.equal(calls.length, 40, '오늘을 뺀 최근 20거래일 × 2종목');
    assert.ok(!calls.some(([, day]) => day === '20261229'));
});
