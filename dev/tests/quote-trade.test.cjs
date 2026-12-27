'use strict';
// 오늘 거래된 값인지 가리는 기준 하나(2026-12-28). 세 곳(전고 돌파 판정 · 분 기록 · 체결강도 수집)이 같은 함수를 쓴다.
const test = require('node:test'), assert = require('node:assert/strict');
const { tradeState } = require('../../quote-trade');
const { evaluate } = require('../../watchlist-screen');

test('거래량과 날짜로 네 가지 상태를 가린다', () => {
    const today = '20261228';
    assert.equal(tradeState({ volume: '5000', dt: today, today }), 'traded');
    assert.equal(tradeState({ volume: '+5000', today }), 'traded', '부호가 붙어도 절대값으로 본다');
    assert.equal(tradeState({ volume: '-5000', today }), 'traded');
    assert.equal(tradeState({ volume: 0, dt: today, today }), 'untraded');
    assert.equal(tradeState({ volume: '0', today }), 'untraded');
    assert.equal(tradeState({ volume: '1000', dt: '20261224', today }), 'stale', '어제 이전 날짜면 거래량이 있어도 오늘 값이 아니다');
    assert.equal(tradeState({ volume: 0, dt: '20261224', today }), 'stale');
    for (const volume of [undefined, null, '', ' ', 'abc']) assert.equal(tradeState({ volume, today }), 'unknown', `거래량 ${JSON.stringify(volume)}`);
});

test('확인할 값을 안 주면 그 항목은 보지 않는다', () => {
    assert.equal(tradeState({ volume: 10, dt: '20261224' }), 'traded', '오늘 날짜를 모르면 날짜는 보지 않는다');
    assert.equal(tradeState({ volume: 10, dt: '', today: '20261228' }), 'traded', 'dt가 비어 있으면 날짜는 보지 않는다');
    assert.equal(tradeState(), 'unknown');
});

const trend = () => Array.from({ length: 25 }, (_, i) => ({ close: 100 + i, high: 101 + i, vol: 1000 }));

test('전고 돌파 판정: 거래량이 0이거나 날짜가 어제인 시세는 어제 봉으로 통과시키지 않는다', () => {
    const today = '20261228', bars = trend();
    assert.equal(evaluate({ bars, live: null, days: 10, liveSession: false }).pass, true, '전제: 어제 기준으로는 전고 돌파');
    for (const live of [{ close: 124, high: 125, vol: 0 }, { close: 124, high: 125, vol: 0, dt: today }, { close: 130, high: 131, vol: 900, dt: '20261224' }]) {
        const result = evaluate({ bars, live, days: 10, liveSession: true, today });
        assert.equal(result.pass, false, JSON.stringify(live));
        assert.equal(result.reason, 'no-live');
    }
    assert.equal(evaluate({ bars, live: { close: 130, high: 131, vol: 900, dt: today }, days: 10, liveSession: true, today }).pass, true, '오늘 거래된 시세는 오늘 봉으로 판정한다');
    assert.equal(evaluate({ bars, live: { close: 130, high: 131, vol: 900 }, days: 10, liveSession: true, today }).pass, true, 'dt가 없는 시세(과거 날짜 재계산)는 거래량만 본다');
    assert.equal(evaluate({ bars, live: { close: 130, high: 131, vol: null }, days: 10, liveSession: true, today }).bars, 26, '거래량 항목이 없으면 예전처럼 오늘 봉으로 붙인다');
});
