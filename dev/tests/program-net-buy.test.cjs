'use strict';
// 순위표 프로그램 순매수(2026-12-22): ka90008 종목별 호출, 가장 늦은 시각 값, 30초 재사용, 실패 · 지연 처리.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProgramNetBuyReader, parseSigned, latestNetBuy } = require('../../program-net-buy');

test('부호 표기와 가장 늦은 시각 줄 선택(목록 순서와 무관)', () => {
    assert.equal(parseSigned('--40'), -40);
    assert.equal(parseSigned('+1,234'), 1234);
    assert.equal(parseSigned(''), null);
    assert.equal(latestNetBuy([{ tm: '101400', prm_netprps_amt: '5' }, { tm: '101500', prm_netprps_amt: '--7' }, { tm: '090000', prm_netprps_amt: '1' }]), -7);
    assert.equal(latestNetBuy([]), null);
    assert.equal(latestNetBuy(undefined), null);
});

test('종목마다 한 번 호출 · 금액(amt_qty_tp 1) · 30초 재사용 · 거래소 꼬리', async () => {
    let clock = Date.parse('2026-12-22T01:00:00Z'); const calls = [];
    const http = { post: async (url, body, { headers }) => { calls.push({ url, body, api: headers['api-id'] }); return { data: { stk_tm_prm_trde_trnsn: [{ tm: '090100', prm_netprps_amt: '10' }, { tm: '090200', prm_netprps_amt: '-25' }] } }; } };
    const reader = createProgramNetBuyReader({ http, now: () => clock });
    const first = await reader.read(['005930', '000660', '005930'], 'token', '_AL');
    assert.equal(calls.length, 2, '같은 코드는 한 번');
    assert.ok(calls.every(call => call.api === 'ka90008' && call.url.endsWith('/api/dostk/mrkcond') && call.body.amt_qty_tp === '1' && /^\d{8}$/.test(call.body.date)));
    assert.deepEqual(calls.map(call => call.body.stk_cd).sort(), ['000660_AL', '005930_AL']);
    assert.equal(first.get('005930'), -25);
    clock += 20000; await reader.read(['005930'], 'token', '_AL'); assert.equal(calls.length, 2, '30초 안에는 다시 부르지 않는다');
    clock += 20000; await reader.read(['005930'], 'token', '_AL'); assert.equal(calls.length, 3, '30초가 지나면 다시 부른다');
    await reader.read(['005930'], 'token', '_NX'); assert.equal(calls.at(-1).body.stk_cd, '005930_NX');
});

test('실패하면 이전 값을 두고 10초 뒤에 다시 · 늦은 응답은 기다리지 않는다', async () => {
    let clock = 1_000_000, fail = false, hang = false; let calls = 0; const logs = [];
    const http = { post: async () => { calls++; if (hang) return new Promise(() => {}); if (fail) throw new Error('boom'); return { data: { stk_tm_prm_trde_trnsn: [{ tm: '090000', prm_netprps_amt: '7' }] } }; } };
    const reader = createProgramNetBuyReader({ http, now: () => clock, log: m => logs.push(m) });
    assert.equal((await reader.read(['005930'], 't')).get('005930'), 7);
    clock += 31000; fail = true;
    assert.equal((await reader.read(['005930'], 't')).get('005930'), 7, '실패해도 이전 값');
    assert.equal(calls, 2); assert.equal(logs.filter(m => m.includes('조회 실패')).length, 1); assert.ok(logs.some(m => m.includes('표본')), '처음 응답 모양을 기록한다');
    clock += 5000; await reader.read(['005930'], 't'); assert.equal(calls, 2, '10초 안에는 재시도하지 않는다');
    clock += 6000; fail = false; await reader.read(['005930'], 't'); assert.equal(calls, 3);
    hang = true; clock += 40000; const started = Date.now();
    const late = await reader.read(['005930', '000660'], 't', '_AL', 50);
    assert.ok(Date.now() - started < 1000, '늦은 응답을 기다리지 않는다');
    assert.equal(late.get('000660'), null);
});

test('응답 줄을 onRows로 넘긴다(멀티 차트 프로그램 선, 2026-12-28). onRows가 던져도 표 값은 그대로다', async () => {
    const seen = [];
    const http = { post: async () => ({ data: { stk_tm_prm_trde_trnsn: [{ tm: '090100', prm_netprps_amt: '10' }, { tm: '090200', prm_netprps_amt: '--4' }] } }) };
    const reader = createProgramNetBuyReader({ http, now: () => Date.parse('2026-12-28T01:00:00Z'), onRows: (key, rows) => { seen.push({ key, rows }); throw new Error('기록 실패'); }, log: () => {} });
    const values = await reader.read(['005930'], 'token', '_AL');
    assert.equal(seen.length, 1); assert.equal(seen[0].key, '005930_AL'); assert.equal(seen[0].rows.length, 2);
    assert.equal(values.get('005930'), -4);
});

test('LS 초과(IGW00201)가 나면 직전 요청과의 실제 간격을 로그에 남긴다(2026-12-30)', async () => {
    let clock = Date.parse('2026-12-30T01:00:00Z'); const logs = []; let n = 0;
    const ls = { fetch: async (code, trace) => { if (trace) trace.sentAt = clock; n++; if (n === 2) throw new Error('LS t1637 500 IGW00201'); return [{ time: '090100', jp_netslmt: '1' }]; } };
    const reader = createProgramNetBuyReader({ http: { post: async () => ({ data: {} }) }, ls, source: () => 'ls', now: () => clock, log: m => logs.push(m), pause: async ms => { clock += ms; } });
    await reader.read(['005930'], 'token', '_AL', 0, 0); await new Promise(r => setImmediate(r));
    clock += 100; await reader.read(['000660'], 'token', '_AL', 0, 0); await new Promise(r => setImmediate(r));
    const line = logs.find(m => m.startsWith('[프로그램 LS 초과]'));
    assert.ok(line, 'IGW00201이면 간격 로그가 남는다: ' + logs.join(' | '));
    assert.match(line, /직전 보냄과 간격 \d+ms/);
    assert.match(line, /직전 응답 끝과 간격 \d+ms/);
    assert.match(line, /깨어남 지연 \d+ms/);
});

test('LS 초과 로그에 LS 응답 설명이 붙는다(2026-12-30)', async () => {
    let clock = Date.parse('2026-12-30T01:00:00Z'); const logs = [];
    const ls = { fetch: async (code, trace) => { if (trace) trace.sentAt = clock; const e = new Error('LS t1637 500 IGW00201'); e.lsDetail = 'rsp_msg=호출 거래건수를 초과하였습니다. · 머리글 x-a=1'; throw e; } };
    const reader = createProgramNetBuyReader({ http: { post: async () => ({ data: {} }) }, ls, source: () => 'ls', now: () => clock, log: m => logs.push(m), pause: async ms => { clock += ms; } });
    await reader.read(['005930'], 'token', '_AL', 0, 0); await new Promise(r => setImmediate(r));
    const line = logs.find(m => m.startsWith('[프로그램 LS 초과]'));
    assert.ok(line, logs.join(' | '));
    assert.match(line, /rsp_msg=호출 거래건수를 초과하였습니다\./);
});
