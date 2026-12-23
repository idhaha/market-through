'use strict';
// ka10095 시세 공유(2026-12-23): 두 순위 표가 같은 종목의 값을 나눠 쓴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiwoomQuotes } = require('../../kiwoom-quotes');

const make = (options = {}) => {
    const calls = []; let clock = 1000, price = 100;
    const http = { post: async (url, body, config) => { calls.push({ body: body.stk_cd.split('|'), api: config.headers['api-id'] }); const mine = price;
        return { data: { atn_stk_infr: body.stk_cd.split('|').map(code => ({ stk_cd: code, mac: String(mine * 10), cntr_str: '120.00', trde_prica: '5' })) } }; } };
    return { calls, quotes: createKiwoomQuotes({ http, now: () => clock, ...options }), tick: ms => { clock += ms; }, setPrice: value => { price = value; } };
};

test('같은 종목 · 같은 거래소는 짧은 시간 안에 한 번만 부르고 두 표가 같은 값을 받는다', async () => {
    const t = make();
    const first = await t.quotes.read(['005930', '000660'], '_AL', 'tok');
    t.setPrice(200); t.tick(3000);
    const second = await t.quotes.read(['000660_AL', '005930'], '_AL', 'tok'); // 다른 표가 꼬리 달린 코드로 물어도 같은 종목
    assert.equal(t.calls.length, 1, '호출 1번');
    assert.equal(t.calls[0].api, 'ka10095'); assert.deepEqual(t.calls[0].body, ['005930_AL', '000660_AL']);
    assert.equal(first.get('005930').mac, '1000'); assert.equal(second.get('005930').mac, first.get('005930').mac, '두 표의 시가총액이 같다');
});

test('시간이 지나면 새로 받고, 거래소가 다르면 따로 받으며, 새 종목만 더 부른다', async () => {
    const t = make({ ttlMs: 10000 });
    await t.quotes.read(['005930'], '_AL', 'tok');
    t.tick(11000); t.setPrice(200);
    assert.equal((await t.quotes.read(['005930'], '_AL', 'tok')).get('005930').mac, '2000', '10초가 지나면 새 값');
    await t.quotes.read(['005930'], '_NX', 'tok'); await t.quotes.read(['005930'], '', 'tok');
    assert.deepEqual(t.calls.map(c => c.body[0]), ['005930_AL', '005930_AL', '005930_NX', '005930'], '꼬리마다 따로');
    const before = t.calls.length;
    await t.quotes.read(['005930', '035720'], '_AL', 'tok');
    assert.deepEqual(t.calls.slice(before).map(c => c.body), [['035720_AL']], '이미 받은 종목은 빼고 새 종목만');
});

test('동시에 들어온 요청은 하나로 합치고, 100종목씩 나눠 부르며, 실패하면 던지고 저장하지 않는다', async () => {
    const t = make();
    const [a, b] = await Promise.all([t.quotes.read(['005930', '000660'], '_AL', 'tok'), t.quotes.read(['000660', '005930'], '_AL', 'tok')]);
    assert.equal(t.calls.length, 1, '동시 요청 합침'); assert.equal(a.get('000660').mac, b.get('000660').mac);
    const many = Array.from({ length: 230 }, (_, i) => String(100000 + i));
    const t2 = make(); await t2.quotes.read(many, '_AL', 'tok');
    assert.deepEqual(t2.calls.map(c => c.body.length), [100, 100, 30]);
    let fail = true; const calls = [];
    const flaky = createKiwoomQuotes({ http: { post: async (u, body) => { calls.push(1); if (fail) throw new Error('timeout'); return { data: { atn_stk_infr: [{ stk_cd: '005930_AL', mac: '1' }] } }; } } });
    await assert.rejects(flaky.read(['005930'], '_AL', 'tok'), /timeout/);
    fail = false; assert.equal((await flaky.read(['005930'], '_AL', 'tok')).get('005930').mac, '1'); assert.equal(calls.length, 2, '실패는 저장하지 않아 다시 부른다');
});
