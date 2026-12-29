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
// 서버의 저장 키 함수를 그대로 쓴다(거래대금 돌파 모드는 분봉 크기가 키에 들어간다)
const keyFrom = source.indexOf('const watchlistSnapshotKey =');
const realKey = vm.runInNewContext(source.slice(keyFrom, source.indexOf('\n', keyFrom) + 1) + 'watchlistSnapshotKey');
function make({ settings = {}, past = null } = {}) {
    const store = { settings: JSON.parse(JSON.stringify(settings)), themes: {} };
    const sandbox = { Date, JSON, Object, Array, Set, Math, Promise, Error, String, require: name => require(path.join(__dirname, '..', '..', name)),
        readSettingsFile: () => store.settings, writeJsonAtomically: (file, value) => { store.settings = JSON.parse(JSON.stringify(value)); }, SETTINGS_FILE: 'x',
        stockThemes: { all: () => store.themes, set: changes => { for (const [code, text] of Object.entries(changes)) { if (text) store.themes[code] = text; else delete store.themes[code]; } return Object.keys(changes); } }, // 종목 테마 저장소(stock-themes.js) 흉내
        getAccessToken: async () => 't', process: { env: {} }, watchlistSnapshotKey: realKey,
        watchlistPastResult: async args => { sandbox.pastArgs = args; return past || { items: [], source: 'recalculated' }; } };
    vm.createContext(sandbox);
    vm.runInContext(source.slice(from, to) + '\nthis.breakoutState = breakoutState; this.breakoutChart = breakoutChart; this.breakoutParamsChanged = breakoutParamsChanged;', sandbox);
    return { chart: sandbox.breakoutChart, state: sandbox.breakoutState, changed: sandbox.breakoutParamsChanged, store, sandbox };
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

test('멀티 차트의 테마 선택: 종목 테마 저장소를 바꾸고 rev가 오르며, 목록은 지금 저장된 테마를 쓴다(지우면 바로 빠진다)', async () => {
    const { chart, state, store } = make();
    state.live.set('074|10|0', { at: 1, items: [item('000001', 'A', '반도체'), item('000003', 'C', '')] });
    state.manual = [{ code: '000009', name: 'M' }]; state.manualDay = today;
    store.themes = { '000001': '반도체', '000009': '조선' };
    const themes = async () => Object.fromEntries((await chart.list()).stocks.map(stock => [stock.code, stock.theme]));
    assert.deepEqual(await themes(), { '000001': '반도체', '000003': '', '000009': '조선' }, '직접 넣은 종목도 저장된 테마를 쓴다');
    const rev = chart.view().rev;
    assert.equal(chart.setTheme('000003', '2차전지, 반도체').rev, rev + 1, '바뀌면 rev가 올라 다른 창이 따라온다');
    assert.deepEqual(await themes(), { '000001': '반도체', '000003': '2차전지, 반도체', '000009': '조선' });
    chart.setTheme('000001', '');
    assert.equal((await themes())['000001'], '', '표를 받을 때 붙은 옛 테마가 아니라 지운 값이 바로 보인다');
    assert.throws(() => chart.setTheme('12', '반도체'), /종목코드/);
    assert.throws(() => chart.setTheme('000001', null), /테마가 필요/);
});

test('분봉 크기(2026-12-29): 설정 파일의 값을 읽고, 바꾸면 설정 파일에 저장되며 rev가 오르고, 같은 값이나 목록에 없는 값은 받지 않는다', () => {
    const none = make({ settings: { multiTracking: { tab: 'rank' } } });
    assert.equal(none.chart.view().candle, '3', '저장된 값이 없으면 3분');
    const { chart, store } = make({ settings: { memoHtml: 'x', multiTracking: { candle: '5', tab: 'reg' } } });
    assert.equal(chart.view().candle, '5', '멀티 차트가 저장해 둔 값을 읽는다');
    const rev = chart.view().rev;
    assert.equal(chart.setCandle('5').rev, rev, '같은 값이면 그대로');
    const changed = chart.setCandle('1');
    assert.equal(changed.candle, '1'); assert.equal(changed.rev, rev + 1);
    assert.deepEqual(store.settings.multiTracking, { candle: '1', tab: 'reg' }, '다른 멀티 트래킹 설정은 그대로');
    assert.equal(store.settings.memoHtml, 'x');
    for (const bad of ['', '4', '30', 'abc']) assert.throws(() => chart.setCandle(bad), /분봉 크기/);
    assert.equal(chart.view().candle, '1');
});

test('거래대금 돌파 표: 표 상태의 amount와 분봉 크기에 맞는 마지막 표를 읽고, 분봉을 바꾸면 그 크기로 다시 조회될 때까지 안내한다', async () => {
    const { chart, state } = make({ settings: { multiTracking: { candle: '5' } } });
    state.params = { grp: '074', days: 10, etf: false, amount: true };
    state.live.set('074|10|0|a3', { at: 1, items: [item('000001', 'A', '')] });
    state.live.set('074|10|0', { at: 1, items: [item('000009', 'Z', '')] });
    assert.match((await chart.list()).message, /거래대금 돌파/, '5분봉 표가 아직 없으면 안내(3분봉 표나 평소 표를 보여 주지 않는다)');
    assert.equal((await chart.list()).stocks.length, 0);
    state.live.set('074|10|0|a5', { at: 2, items: [item('000002', 'B', '')] });
    assert.deepEqual((await chart.list()).stocks.map(stock => stock.code), ['000002']);
    state.params.amount = false;
    assert.deepEqual((await chart.list()).stocks.map(stock => stock.code), ['000009'], '체크를 끄면 평소 표');
    assert.equal(chart.view().amount, false);
});

test('표의 기간 · 그룹 · ETF · 거래대금 돌파가 바뀐 조회만 변화로 알린다(멀티 차트가 알아채게, 2026-12-29)', () => {
    const { state, changed } = make();
    const same = { ...state.params };
    assert.equal(changed({ ...same }), false, '같은 설정은 변화가 아니다');
    assert.equal(changed({ ...same, days: 5 }), true, '기간이 바뀌면 변화');
    assert.equal(state.params.days, 5, '새 설정을 기억한다');
    assert.equal(changed({ ...same, days: 5 }), false, '같은 설정을 다시 조회해도 변화가 아니다');
    assert.equal(changed({ ...same, days: 5, grp: '075' }), true, '그룹이 바뀌면 변화');
    assert.equal(changed({ ...same, days: 5, grp: '075', etf: true }), true, 'ETF 포함이 바뀌면 변화');
    assert.equal(changed({ ...same, days: 5, grp: '075', etf: true, amount: true }), true, '거래대금 돌파가 바뀌면 변화');
});
