'use strict';
// 시장구분 저장(2026-12-29): 재시작 흉내, code 있는 '?' 저장, code 없는 항목 제외, 깨진 파일, 90일 경과, 변경 없을 때 쓰지 않음.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createMarketCacheStore, isStockCode } = require('../../market-cache-store');

const DAY = Date.parse('2026-12-29T01:00:00Z');
const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcs-')), 'sub', 'market-cache.json');

test('종목 코드 모양: 6~7자리 영숫자, BLANK · 빈 값 · 꼬리 붙은 코드는 거른다', () => {
    for (const ok of ['005930', '0001A0', 'Q500001']) assert.equal(isStockCode(ok), true, ok);
    for (const bad of ['BLANK', 'blank', '', null, undefined, '005930_AL', '12345']) assert.equal(isStockCode(bad), false, String(bad));
});

test('저장 → 새 객체로 읽기(재시작): code가 있는 항목만 복원, 제외 확인(?)도 복원, code 없는 이름만 항목은 저장 안 함', () => {
    const file = tempFile(), first = { '005930': { type: 'K', code: '0', name: '삼성전자' }, '069500': { type: '?', code: '8' }, '000660': { name: '이름만' }, BLANK: { type: 'K', code: '0' } };
    const store = createMarketCacheStore({ file, cache: first, now: () => DAY });
    store.load(); assert.equal(store.save(), true);
    const second = {}; const reopened = createMarketCacheStore({ file, cache: second, now: () => DAY });
    assert.equal(reopened.load(), 2);
    assert.deepEqual(second['005930'], { type: 'K', code: '0', name: '삼성전자' });
    assert.deepEqual(second['069500'], { type: '?', code: '8' });
    assert.equal(second['000660'], undefined); assert.equal(second.BLANK, undefined);
});

test('바뀐 것이 없으면 다시 쓰지 않고, 새 종목이 더해지면 쓴다', () => {
    const file = tempFile(), cache = { '005930': { type: 'K', code: '0' } };
    const store = createMarketCacheStore({ file, cache, now: () => DAY }); store.load();
    assert.equal(store.save(), true);
    assert.equal(store.save(), false);
    cache['035720'] = { type: 'Q', code: '10' };
    assert.equal(store.save(), true);
});

test('깨진 파일은 빈 상태로 시작하고, 90일이 지난 항목은 버려 다시 묻게 한다', () => {
    const file = tempFile(); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{깨짐');
    const logs = []; const cache = {};
    createMarketCacheStore({ file, cache, now: () => DAY, log: line => logs.push(line) }).load();
    assert.deepEqual(cache, {}); assert.ok(logs.some(line => /읽지 못해/.test(line)));
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: { '005930': { type: 'K', code: '0', at: '20260101' }, '000660': { type: 'K', code: '0', at: '20261201' } } }));
    createMarketCacheStore({ file, cache, now: () => DAY }).load();
    assert.equal(cache['005930'], undefined, '90일 지난 항목은 버린다'); assert.ok(cache['000660']);
});

test('저장 시각 기록(at)은 처음 본 날짜로 유지되고, 읽고 다시 저장해도 늘어나지 않는다', () => {
    const file = tempFile(), cache = { '005930': { type: 'K', code: '0' } };
    const store = createMarketCacheStore({ file, cache, now: () => DAY }); store.load(); store.save();
    const later = createMarketCacheStore({ file, cache: {}, now: () => DAY + 5 * 86400000 }); later.load();
    assert.equal(later.save(), false, '내용이 같으면 다시 쓰지 않는다');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).items['005930'].at, '20261229');
});

test('server.js는 시장구분 저장을 로그 준비(retainedLogs · fileLog) 뒤에 읽는다(2026-12-29 오라클 시작 실패 재발 방지)', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    const logReady = source.indexOf('function fileLog(message)'), loaded = source.indexOf('marketCacheStore.load()');
    assert.ok(logReady > 0 && loaded > 0, '두 곳이 모두 있어야 한다');
    assert.ok(loaded > source.indexOf('const retainedLogs'), 'retainedLogs 뒤');
    assert.ok(loaded > logReady, 'fileLog 정의 뒤');
});
