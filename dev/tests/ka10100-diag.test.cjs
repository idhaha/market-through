'use strict';
// ka10100 호출 진단(2026-12-29): 빈 코드 · 캐시 상태 · 호출한 곳 · 같은 종목 반복을 센다. 호출 동작은 바꾸지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKa10100Diag, callerOf, bodyCode } = require('../../ka10100-diag');

test('요청 본문에서 종목 코드를 읽는다(문자열 · 객체 · 없음)', () => {
    assert.equal(bodyCode({ stk_cd: '005930' }), '005930');
    assert.equal(bodyCode('{"stk_cd":"000660_AL"}'), '000660_AL');
    assert.equal(bodyCode({}), '');
    assert.equal(bodyCode('깨진 글'), '');
});

test('캐시 상태 · 빈 코드 · 반복 종목을 한 줄로 모으고 비운다', () => {
    const cache = { '005930': { code: '0' }, '000660': { name: '이름만' } }, logs = [];
    const diag = createKa10100Diag({ lookup: code => cache[code], log: line => logs.push(line) });
    diag.note('005930', 'server.js:1081'); diag.note('005930_AL', 'server.js:1081');
    diag.note('000660', 'server.js:1288'); diag.note('', 'server.js:1838'); diag.note('123456', 'server.js:1288');
    const line = diag.flush();
    assert.match(line, /5건/); assert.match(line, /빈 코드 1/);
    assert.match(line, /server\.js:1081 2/); assert.match(line, /server\.js:1288 2/);
    assert.match(line, /code 0 2/); assert.match(line, /이름만 있음 1/); assert.match(line, /캐시 없음 1/);
    assert.match(line, /서로 다른 종목 3/); assert.match(line, /2회 이상 부른 종목 1\(005930 2\)/);
    assert.equal(logs.length, 1);
    assert.equal(diag.flush(), null, '비운 뒤 호출이 없으면 줄을 남기지 않는다');
});

test('http.post에서 api-id가 ka10100인 것만 세고, 결과는 그대로 통과한다', async () => {
    const logs = []; let timerFn = null;
    const http = { post: async (url, data) => ({ data: { ok: true, url, data } }) };
    const diag = createKa10100Diag({ lookup: () => null, log: line => logs.push(line), setTimer: fn => { timerFn = fn; return { unref() {} }; } });
    diag.install(http);
    async function enrich() { return http.post('http://x/stkinfo', { stk_cd: '005930' }, { headers: { 'api-id': 'ka10100' } }); }
    const a = await enrich();
    await http.post('http://x/stkinfo', { stk_cd: '005930' }, { headers: { 'api-id': 'ka10001' } });
    assert.equal(a.data.ok, true, '요청 결과는 바뀌지 않는다');
    timerFn();
    assert.equal(logs.length, 1); assert.match(logs[0], /1건/); assert.match(logs[0], /ka10100-diag\.test\.cjs:\d+ 1/, '호출한 쪽 파일과 줄이 남는다');
});

test('호출한 곳은 이 파일과 라이브러리를 빼고 프로젝트 코드 줄을 고른다', () => {
    const stack = 'Error\n    at note (D:\\p\\ka10100-diag.js:10:5)\n    at D:\\p\\node_modules\\axios\\lib\\x.js:5:5\n    at async enrich (D:\\p\\server.js:1081:30)';
    assert.equal(callerOf(stack), 'server.js:1081');
});
