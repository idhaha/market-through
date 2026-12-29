'use strict';
// 테마 색 API(2026-12-29): GET /api/theme-colors · PUT /api/theme-colors는 server.js의 그 블록을 꺼내 가짜 의존성으로 실행한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
const from = source.indexOf('const themeColorsRead ='), to = source.indexOf("app.get('/api/settings'");
assert.ok(from > 0 && to > from, 'server.js에서 테마 색 블록을 찾지 못했습니다');
function make(settings) {
    const store = { settings: JSON.parse(JSON.stringify(settings)), writes: 0 }, routes = {};
    const app = { get: (route, fn) => { routes['GET ' + route] = fn; }, put: (route, fn) => { routes['PUT ' + route] = fn; } };
    const sandbox = { JSON, Object, Array, Number, readSettingsFile: () => store.settings, SETTINGS_FILE: 'x', app,
        writeJsonAtomically: (file, value) => { store.writes++; store.settings = JSON.parse(JSON.stringify(value)); } };
    vm.createContext(sandbox); vm.runInContext(source.slice(from, to), sandbox);
    const call = async (key, body) => { const out = { status: 200 }; await routes[key]({ body }, { set() { return this; }, status(code) { out.status = code; return this; }, json(value) { out.body = value; return this; } }); return out; };
    return { store, call };
}
test('테마 색: 저장된 { 테마: 번호 }를 그대로 주고, 새 테마만 더하며 이미 있는 테마의 색은 바꾸지 않는다', async () => {
    const { store, call } = make({ other: 1, multiTracking: { candle: '3', 'theme-colors': JSON.stringify({ 반도체: 1 }) } });
    assert.deepEqual((await call('GET /api/theme-colors')).body.colors, { 반도체: 1 });
    const put = await call('PUT /api/theme-colors', { colors: { 반도체: 5, 로봇: 2 } });
    assert.deepEqual(put.body.colors, { 반도체: 1, 로봇: 2 }, '있던 색은 그대로, 새 테마만 더한다');
    assert.deepEqual(JSON.parse(store.settings.multiTracking['theme-colors']), { 반도체: 1, 로봇: 2 });
    assert.equal(store.settings.multiTracking.candle, '3', '멀티 트래킹의 다른 설정은 그대로'); assert.equal(store.settings.other, 1);
    const before = store.writes;
    await call('PUT /api/theme-colors', { colors: { 로봇: 9 } });
    assert.equal(store.writes, before, '더할 것이 없으면 파일을 다시 쓰지 않는다');
});
test('테마 색: 잘못된 값 · 설정 파일이 없을 때는 저장하지 않는다', async () => {
    const empty = make({});
    assert.equal((await empty.call('PUT /api/theme-colors', { colors: { 로봇: 2 } })).status, 409);
    assert.deepEqual((await empty.call('GET /api/theme-colors')).body.colors, {});
    const { call, store } = make({ multiTracking: {} });
    for (const colors of [null, [], {}, { 로봇: 12 }, { 로봇: -1 }, { 로봇: 1.5 }, { 로봇: '1' }, { ['가'.repeat(41)]: 1 }]) assert.equal((await call('PUT /api/theme-colors', { colors })).status, 400, JSON.stringify(colors));
    assert.equal(store.writes, 0);
});
