'use strict';
// 전고 돌파 날짜별 저장(2026-12-27): 거래일마다 마지막 표를 남기고 보관 일수만큼만 둔다(기본 125거래일). 과거 날짜 재계산용 atDay도 확인한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWatchlistSnapshots } = require('../../watchlist-snapshots');
const screen = require('../../watchlist-screen');

test('같은 날 다시 저장하면 마지막 표가 남고, 8번째 날이 되면 가장 오래된 날이 지워진다', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-snap-'));
    const store = createWatchlistSnapshots({ directory, keep: 7 });
    assert.equal(store.save('20261201', '074|10|0', { items: [1] }), true);
    store.save('20261201', '074|10|0', { items: [1, 2] });
    store.save('20261201', '074|20|0', { items: [9] });
    assert.deepEqual(store.read('20261201', '074|10|0').payload, { items: [1, 2] }, '같은 날 마지막 조회가 남는다');
    assert.deepEqual(store.read('20261201', '074|20|0').payload, { items: [9] }, '기간이 다르면 따로 남는다');
    assert.equal(store.read('20261201', '074|60|0'), null);
    for (const day of ['20261202', '20261203', '20261204', '20261207', '20261208', '20261209']) store.save(day, 'k', { day });
    assert.equal(store.days().length, 7);
    store.save('20261210', 'k', { day: '20261210' });
    assert.deepEqual(store.days(), ['20261202', '20261203', '20261204', '20261207', '20261208', '20261209', '20261210'], '7일치만 두고 가장 오래된 20261201이 지워진다');
    assert.equal(store.read('20261201', '074|10|0'), null);
    assert.equal(store.save('2026-12-11', 'k', {}), false, '날짜 형식이 틀리면 저장하지 않는다');
});

test('과거 날짜 재계산: 그날 앞 봉으로 정배열 · 신고가를 따지고 그날 봉이 없으면 null', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({ dt: String(20261101 + i), close: 100 + i, high: 101 + i, vol: 1000, amt: 50 }));
    assert.equal(screen.atDay(bars, '20260101'), null);
    const at = screen.atDay(bars, '20261125');
    assert.equal(at.bar.close, 124); assert.equal(at.before.length, 24); assert.equal(at.prev.close, 123);
    const passed = screen.evaluate({ bars: at.before, live: { close: at.bar.close, high: at.bar.high, vol: at.bar.vol }, days: 10, liveSession: true });
    assert.equal(passed.pass, true, '꾸준히 오른 종목은 그날 정배열이고 10일 신고가');
    const flat = screen.evaluate({ bars: at.before, live: { close: 90, high: 90, vol: 1000 }, days: 10, liveSession: true });
    assert.equal(flat.pass, false, '그날 고가가 앞선 10일 최고가를 못 넘으면 제외');
});
