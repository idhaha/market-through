'use strict';
// 표를 조회하지 않는 동안에도 분 기록을 이어 간다(2026-12-29, watchlist-minute-recorder.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const { createMinuteRecorder } = require('../../watchlist-minute-recorder');

const quote = (code, cur, vol = 1000, amount = 5000) => ({ code, cur, high: cur + 5, low: cur - 5, vol, amount, dt: '20261229', power: 100 });
const make = (nowText, { codes = ['000001', '000002'], hidden = [], extra = [], enabled = true, openDate = () => true, fetch } = {}) => {
    const clock = { t: Date.parse(nowText) }, calls = [];
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'rec-')), openDate });
    minutes.touchMembers('20261229', codes);
    const recorder = createMinuteRecorder({ minutes, openDate, now: () => clock.t, enabled: () => enabled, hiddenCodes: () => hidden, extraCodes: () => extra, log: () => {},
        fetchQuotes: async list => { calls.push(list); return fetch ? fetch(list, calls.length) : list.map(code => quote(code, 1000 + calls.length)); } });
    return { recorder, minutes, calls, clock };
};

test('장중에는 그날 표에서 본 종목과 직접 넣은 종목을 한 번에 받아 분 기록으로 남긴다(숨긴 종목은 뺀다)', async () => {
    const { recorder, minutes, calls } = make('2026-12-29T10:00:05+09:00', { hidden: ['000002'], extra: ['000009'] });
    await recorder.tick();
    assert.equal(calls.length, 1); assert.deepEqual(calls[0].slice().sort(), ['000001', '000009']);
    assert.ok(minutes.hasTick('20261229', '000001', 600) && minutes.hasTick('20261229', '000009', 600));
    assert.ok(!minutes.hasTick('20261229', '000002', 600));
});

test('이미 그 분에 기록이 있는 종목은 부르지 않고, 다음 분에는 다시 받는다', async () => {
    const { recorder, minutes, calls, clock } = make('2026-12-29T10:00:05+09:00');
    await recorder.tick(); await recorder.tick();
    assert.equal(calls.length, 1, '같은 분 두 번째는 받을 종목이 없다');
    clock.t += 60000; await recorder.tick();
    assert.equal(calls.length, 2);
    assert.deepEqual(minutes.read('000001', '20261229').candles.map(row => row[0]), [600, 601]);
});

test('장 밖 · 휴장일 · 꺼진 PC · 표에서 본 적 없는 날에는 증권사를 부르지 않는다', async () => {
    for (const [nowText, options] of [['2026-12-29T07:59:00+09:00', {}], ['2026-12-29T20:01:00+09:00', {}], ['2026-12-29T10:00:00+09:00', { openDate: () => false }],
        ['2026-12-29T10:00:00+09:00', { enabled: false }], ['2026-12-29T10:00:00+09:00', { codes: [] }]]) {
        const { recorder, calls } = make(nowText, options);
        await recorder.tick();
        assert.equal(calls.length, 0, nowText + JSON.stringify(Object.keys(options)));
    }
});

test('100종목씩 나눠 받고, 어제 값(stale) · 현재가 없음은 기록하지 않으며, 실패해도 다음 분에 다시 한다', async () => {
    const many = Array.from({ length: 130 }, (_, i) => String(100000 + i));
    const { recorder, minutes, calls, clock } = make('2026-12-29T10:00:05+09:00', { codes: many,
        fetch: (list, n) => { if (n === 1) throw new Error('429'); return list.map(code => code === '100001' ? { ...quote(code, 1000), dt: '20261228' } : code === '100002' ? quote(code, 0) : quote(code, 1000)); } });
    await recorder.tick();                       // 첫 호출 실패: 던지지 않고 끝난다
    assert.equal(calls.length, 1);
    clock.t += 60000; await recorder.tick();
    assert.deepEqual(calls.slice(1).map(list => list.length), [100, 30]);
    assert.ok(!minutes.hasTick('20261229', '100001', 601) && !minutes.hasTick('20261229', '100002', 601));
    assert.ok(minutes.hasTick('20261229', '100003', 601));
});

test('앞의 한 번이 끝나기 전에는 다시 시작하지 않는다', async () => {
    let release; const gate = new Promise(resolve => { release = resolve; });
    const { recorder, calls } = make('2026-12-29T10:00:05+09:00', { fetch: async list => { await gate; return list.map(code => quote(code, 1000)); } });
    const first = recorder.tick(), second = recorder.tick();
    assert.equal(first, second);
    release(); await first;
    assert.equal(calls.length, 1);
});

test('등록 종목(skipCodes)은 새로 부르지 않는다: 체결강도 수집이 매분 받아 넘겨 준다', async () => {
    const clock = { t: Date.parse('2026-12-29T10:00:52+09:00') }, calls = [];
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'rec-')), openDate: () => true });
    minutes.touchMembers('20261229', ['000001', '000002', '000003']);
    const recorder = createMinuteRecorder({ minutes, openDate: () => true, now: () => clock.t, skipCodes: () => ['000002'], log: () => {},
        fetchQuotes: async list => { calls.push(list); return list.map(code => quote(code, 1000)); } });
    await recorder.tick();
    assert.deepEqual(calls[0].slice().sort(), ['000001', '000003']);
    const none = createMinuteRecorder({ minutes, openDate: () => true, now: () => clock.t + 60000, skipCodes: () => ['000001', '000002', '000003'], log: () => {}, fetchQuotes: async list => { calls.push(list); return []; } });
    await none.tick();
    assert.equal(calls.length, 1, '받을 종목이 없으면 호출하지 않는다');
});
