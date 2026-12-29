'use strict';
// 프로그램 순매수 원천(2026-12-29): 표 응답 비대기 · 거래일 구분 · LS 원천 · 우선순위 · 키움 예비 상한 · 장 마감 뒤 간격.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProgramNetBuyReader, parseLsRows } = require('../../program-net-buy');

const DAY1 = Date.parse('2026-12-29T01:00:00Z'); // 한국 10:00
const kiwoomRows = (amount = '-5') => ({ data: { stk_tm_prm_trde_trnsn: [{ tm: '100000', prm_netprps_amt: amount }] } });
const lsRow = (time, svalue, date = '20261229') => ({ date, time, svalue: String(svalue), svolume: '1' });

test('waitMs 0이면 느린 응답을 기다리지 않고 null을 돌려주며, 뒤에서 채운다', async () => {
    let release; const gate = new Promise(resolve => { release = resolve; });
    const http = { post: async () => { await gate; return kiwoomRows('-5'); } };
    const reader = createProgramNetBuyReader({ http, now: () => DAY1 });
    const started = Date.now();
    const first = await reader.read(['005930'], 'tk', '_AL', 0);
    assert.ok(Date.now() - started < 100, '기다리지 않는다');
    assert.equal(first.get('005930'), null);
    release(); await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await reader.read(['005930'], 'tk', '_AL', 0)).get('005930'), -5, '뒤에서 채워진 값은 다음 읽기에 나온다');
});

test('어제 저장한 값은 오늘 읽을 때 null이고 다시 받는다', async () => {
    let clock = DAY1, calls = 0;
    const reader = createProgramNetBuyReader({ http: { post: async () => { calls++; return kiwoomRows('-5'); } }, now: () => clock });
    assert.equal((await reader.read(['005930'], 'tk', '_AL')).get('005930'), -5);
    clock += 86400000; // 다음 날 같은 시각(30초 재사용 시간은 지났지만, 날짜가 달라서 값도 비워야 한다)
    const next = await reader.read(['005930'], 'tk', '_AL', 0);
    assert.equal(next.get('005930'), null, '어제 값은 보이지 않는다');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 2);
});

test('빈 종목 코드는 부르지 않는다', async () => {
    let calls = 0;
    const reader = createProgramNetBuyReader({ http: { post: async () => { calls++; return kiwoomRows(); } }, now: () => DAY1 });
    await reader.read(['', '  ', undefined], 'tk', '_AL', 0);
    assert.equal(calls, 0);
});

test('LS 줄 읽기: 천원→백만원, 가장 늦은 줄이 값, 기록 줄은 1분 당김, 오늘이 아니면 null', () => {
    const parsed = parseLsRows([lsRow('100100', 5000000), lsRow('100200', -12500000), lsRow('095900', 4000000), lsRow('100000', 1, '20261228')], '20261229');
    assert.equal(parsed.value, -12500);
    assert.deepEqual(parsed.rows.map(row => row.tm).sort(), ['095800', '100000', '100100']);
    assert.equal(parsed.rows.find(row => row.tm === '100100').prm_netprps_amt, '-12500');
    assert.equal(parseLsRows([lsRow('100000', 1, '20261228')], '20261229').value, null);
    assert.equal(parseLsRows(undefined, '20261229').value, null);
});

test('source가 ls이면 _AL은 LS에서 받고 분 기록으로 넘기며 키움은 부르지 않는다. KRX·NXT 꼬리는 키움', async () => {
    const kiwoom = []; const lsCalls = [], recorded = [];
    const http = { post: async (url, body) => { kiwoom.push(body.stk_cd); return kiwoomRows('-7'); } };
    const ls = { fetch: async code => { lsCalls.push(code); return [lsRow('100100', 3000000), lsRow('100000', 2000000)]; } };
    const reader = createProgramNetBuyReader({ http, ls, source: () => 'ls', now: () => DAY1, pause: async () => {}, onRows: (key, rows) => recorded.push({ key, rows }) });
    const values = await reader.read(['005930'], 'tk', '_AL');
    assert.equal(values.get('005930'), 3000);
    assert.deepEqual(lsCalls, ['005930']); assert.deepEqual(kiwoom, []);
    assert.equal(recorded.length, 1); assert.equal(recorded[0].key, '005930_AL'); assert.deepEqual(recorded[0].rows.map(row => row.tm), ['100000', '095900']);
    await reader.read(['000660'], 'tk', '_NX');
    await reader.read(['035420'], 'tk', '');
    assert.deepEqual(kiwoom.sort(), ['000660_NX', '035420'], 'KRX · NXT는 키움');
});

test('LS 대기열: 전고 돌파(우선 0)가 먼저, 호출 사이를 1초 넘게 비운다, 종목당 60초 재사용', async () => {
    let clock = DAY1; const order = [], waits = [];
    const ls = { fetch: async code => { order.push(code); return [lsRow('100000', 1000)]; } };
    const reader = createProgramNetBuyReader({ http: { post: async () => kiwoomRows() }, ls, source: () => 'ls', now: () => clock, fallbackPerMinute: 0,
        pause: async ms => { waits.push(ms); clock += ms; } });
    const lowFirst = reader.read(['000001', '000002'], 'tk', '_AL', 5000, 1);
    const high = reader.read(['000003'], 'tk', '_AL', 5000, 0);
    await Promise.all([lowFirst, high]);
    assert.equal(order[0], '000001', '이미 보낸 첫 건은 그대로 두고');
    assert.ok(order.indexOf('000003') < order.indexOf('000002'), '대기 중에는 우선순위 0이 앞선다');
    assert.ok(waits.some(ms => ms >= 1000), '호출 사이 간격');
    const before = order.length;
    clock += 30000; await reader.read(['000003'], 'tk', '_AL', 0);
    assert.equal(order.length, before, '60초 안에는 다시 부르지 않는다');
    clock += 40000; await reader.read(['000003'], 'tk', '_AL', 5000);
    assert.equal(order.length, before + 1, '60초가 지나면 다시 부른다');
});

test('LS가 실패하면 키움 예비를 분당 상한까지만 쓰고, 예비 응답은 분 기록으로 넘기지 않는다', async () => {
    let clock = DAY1; const kiwoom = [], recorded = [];
    const http = { post: async (url, body) => { kiwoom.push(body.stk_cd); return kiwoomRows('-9'); } };
    const ls = { fetch: async () => { throw new Error('LS t1637 500'); } };
    const reader = createProgramNetBuyReader({ http, ls, source: () => 'ls', now: () => clock, fallbackPerMinute: 2, pause: async ms => { clock += ms; }, onRows: (key, rows) => recorded.push(key), log: () => {} });
    const values = await reader.read(['000001', '000002', '000003'], 'tk', '_AL', 5000);
    assert.equal(kiwoom.length, 2, '분당 2건까지만');
    assert.equal(values.get('000001'), -9); assert.equal(values.get('000003'), null);
    assert.deepEqual(recorded, [], '예비 응답은 분 기록으로 넘기지 않는다');
});

test('LS 오늘 줄이 없으면(장 시작 전 · 휴장일) 값은 null이고, 예비가 상한 0이면 키움을 부르지 않는다', async () => {
    let calls = 0;
    const reader = createProgramNetBuyReader({ http: { post: async () => { calls++; return kiwoomRows(); } }, ls: { fetch: async () => [lsRow('153000', 9, '20261226')] },
        source: () => 'ls', now: () => DAY1, fallbackPerMinute: 0, pause: async () => {} });
    assert.equal((await reader.read(['005930'], 'tk', '_AL', 5000)).get('005930'), null);
    assert.equal(calls, 0);
    assert.equal(reader.takeStats().noToday, 1);
});

test('장 마감 뒤(isTrading false)에는 재사용 시간이 10분으로 늘어난다', async () => {
    let clock = DAY1, calls = 0, trading = true;
    const reader = createProgramNetBuyReader({ http: { post: async () => { calls++; return kiwoomRows(); } }, now: () => clock, isTrading: () => trading });
    await reader.read(['005930'], 'tk', '_AL'); clock += 60000; await reader.read(['005930'], 'tk', '_AL');
    assert.equal(calls, 2, '장중에는 30초가 지나면 다시 부른다');
    trading = false; clock += 60000; await reader.read(['005930'], 'tk', '_AL');
    assert.equal(calls, 2, '장 마감 뒤에는 10분 안에 다시 부르지 않는다');
    clock += 11 * 60000; await reader.read(['005930'], 'tk', '_AL');
    assert.equal(calls, 3);
});
