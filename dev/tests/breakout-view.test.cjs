'use strict';
// 전고 돌파 표 · 멀티 차트 공용 상태(server.js의 breakoutState / breakoutChart, 2026-12-27): server.js의 그 블록을 꺼내 가짜 의존성으로 실행한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
const from = source.indexOf('const breakoutState = {'), to = source.indexOf("app.get('/api/breakout-view'");
assert.ok(from > 0 && to > from, 'server.js에서 breakoutChart 블록을 찾지 못했습니다');
function make({ settings = {}, past = null } = {}) {
    const store = { settings: JSON.parse(JSON.stringify(settings)) };
    const sandbox = { Date, JSON, Object, Array, Set, Math, Promise, Error, String,
        readSettingsFile: () => store.settings, writeJsonAtomically: (file, value) => { store.settings = JSON.parse(JSON.stringify(value)); }, SETTINGS_FILE: 'x',
        getAccessToken: async () => 't', process: { env: {} }, watchlistSnapshotKey: (g, d, e) => `${g}|${d}|${e ? 1 : 0}`,
        watchlistPastResult: async args => { sandbox.pastArgs = args; return past || { items: [], source: 'recalculated' }; } };
    vm.createContext(sandbox);
    vm.runInContext(source.slice(from, to) + '\nthis.breakoutState = breakoutState; this.breakoutChart = breakoutChart;', sandbox);
    return { chart: sandbox.breakoutChart, state: sandbox.breakoutState, store, sandbox };
}
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const yesterday = new Date(Date.now() + 9 * 3600000 - 86400000 * 3).toISOString().slice(0, 10);
const item = (code, name, theme) => ({ stk_cd: code, stk_nm: name, mkt_type: 'K', theme });

test('날짜는 지난 날만 받고(오늘 · 미래는 오늘 표), 바뀔 때만 rev가 오른다', () => {
    const { chart } = make();
    const first = chart.view();
    assert.equal(first.date, ''); const rev = first.rev;
    assert.equal(chart.setDate(today).date, '', '오늘을 고르면 오늘 표');
    assert.equal(chart.view().rev, rev, '바뀌지 않았으면 rev 그대로');
    assert.equal(chart.setDate(yesterday).date, yesterday); assert.equal(chart.view().rev, rev + 1);
    assert.equal(chart.setDate('').date, ''); assert.equal(chart.view().rev, rev + 2);
    assert.throws(() => chart.setDate('2026/12/01'), /날짜 형식/);
});

test('오늘 표: 마지막 조회 결과가 없으면 안내, 있으면 숨김 · 직접 정한 순서를 따른다', async () => {
    const { chart, state } = make({ settings: { watchlistCustom: { hidden: ['000002'], order: ['000004', '000001'], marked: [] } } });
    assert.match((await chart.list()).message, /한 번 조회/);
    state.live.set('074|10|0', { at: 1, items: [item('000001', 'A', '반도체'), item('000002', 'B', '반도체'), item('000003', 'C', ''), item('000004', 'D', '조선')] });
    const result = await chart.list();
    assert.deepEqual(result.stocks.map(stock => stock.code), ['000004', '000001', '000003'], '숨긴 종목은 빠지고 표에서 정한 순서가 먼저');
    assert.equal(result.hidden, 1);
});

test('과거 날짜: 서버에 받아 둔 그룹 구성으로 그날 표를 불러온다(그룹 구성이 없으면 안내)', async () => {
    const made = make({ past: { items: [item('000010', 'P', '2차전지')], source: 'snapshot' } });
    made.chart.setDate(yesterday);
    assert.match((await made.chart.list()).message, /한 번 조회/);
    made.state.members.set('074', [{ stk_cd: '000010' }]);
    const result = await made.chart.list();
    assert.equal(result.source, 'snapshot'); assert.deepEqual(result.stocks.map(stock => stock.code), ['000010']);
    assert.equal(made.sandbox.pastArgs.day, yesterday.replaceAll('-', ''));
});

test('멀티 차트에서 숨기면 표의 숨김과 같은 값이 바뀌고, 직접 넣은 종목은 20개까지이며 숨김 종목을 직접 넣으면 숨김이 풀린다', async () => {
    const { chart, state, store } = make({ settings: { watchlistCustom: { hidden: [], marked: ['000001'], order: ['000001'] } } });
    state.live.set('074|10|0', { at: 1, items: [item('000001', 'A', ''), item('000002', 'B', '')] });
    const rev = chart.view().rev;
    chart.hide('000001');
    assert.deepEqual(store.settings.watchlistCustom, { hidden: ['000001'], marked: [], order: [] });
    assert.ok(chart.view().rev > rev, '표가 알아채도록 rev가 오른다');
    assert.deepEqual((await chart.list()).stocks.map(stock => stock.code), ['000002']);
    chart.addManual('000001', 'A');
    assert.deepEqual(store.settings.watchlistCustom.hidden, [], '숨겼던 종목을 직접 넣으면 숨김이 풀린다');
    const listed = await chart.list();
    assert.deepEqual(listed.stocks.map(stock => [stock.code, stock.manual]), [['000001', false], ['000002', false]], '표에 있는 종목은 직접 넣어도 한 번만');
    chart.removeManual('000001');
    for (let i = 0; i < 20; i++) chart.addManual(String(100000 + i), 'X');
    assert.throws(() => chart.addManual('999999', 'Y'), /20개/);
    assert.throws(() => chart.hide('12'), /종목코드/);
});
