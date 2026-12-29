'use strict';
// 거래대금 돌파용 LS 분봉 거래대금(2026-12-29, broker-turnover-data.js minuteRows): 키움 429 대신 LS t8452로 하루 분 거래대금을 받는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createBrokerTurnoverData } = require('../../broker-turnover-data');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const { timestamp } = require('../../supply-service');

const make = pages => {
    const calls = [];
    const data = createBrokerTurnoverData({ broker: 'ls', directory: fs.mkdtempSync(path.join(os.tmpdir(), 'lsm-')), now: () => timestamp('20261229', '120000'),
        transport: { setStreams() {} }, getToken: async () => 'token', pause: async () => {},
        http: { post: async (url, body, options) => {
            const params = body.t8452InBlock; calls.push({ url, params, headers: options.headers });
            const page = pages[calls.length - 1] || { rows: [], next: '' };
            return { data: { rsp_cd: '00000', t8452OutBlock1: page.rows, t8452OutBlock: { cts_date: page.next, cts_time: '' } }, headers: { tr_cont_key: 'k' } };
        } } });
    return { data, calls };
};

test('하루 분 거래대금: 통합 거래소로 그날만 받고, 봉 시각을 시작 시각(09:01 → 09:00)으로 바꾸며, 15:30 종가 봉은 그대로 둔다', async () => {
    const { data, calls } = make([{ next: '', rows: [
        { date: '20261224', time: '090200', value: '3' }, // 다른 날은 버린다
        { date: '20261228', time: '090100', value: '1,200' }, { date: '20261228', time: '090200', value: '300' }, { date: '20261228', time: '153000', value: '50' }] }]);
    const rows = await data.minuteRows('005930', '20261228');
    assert.deepEqual(rows, [{ cntr_tm: '20261228090000', amount: 1200 }, { cntr_tm: '20261228090100', amount: 300 }, { cntr_tm: '20261228153000', amount: 50 }]);
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].params.shcode, calls[0].params.sdate, calls[0].params.edate, calls[0].params.exchgubun, calls[0].params.ncnt], ['005930', '20261228', '20261228', 'U', 1]);
    assert.equal(calls[0].headers.tr_cd, 't8452');
});

test('하루가 500행을 넘으면 가장 이른 분부터 이어 받고, 앞선 날로 넘어가면 멈추며, 잘못된 입력은 거절한다', async () => {
    const page1 = Array.from({ length: 3 }, (_, i) => ({ date: '20261228', time: `09${String(10 - i).padStart(2, '0')}00`, value: '10' }));
    const { data, calls } = make([{ next: '20261228', rows: page1 }, { next: '20261224', rows: [{ date: '20261228', time: '080100', value: '7' }, { date: '20261224', time: '200000', value: '9' }] }]);
    const rows = await data.minuteRows('005930', '20261228');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].params.cts_date, '20261228'); assert.equal(calls[1].params.cts_time, '090800');
    assert.equal(rows.length, 4); assert.equal(rows[0].cntr_tm, '20261228080000'); assert.equal(rows[0].amount, 7);
    await assert.rejects(() => data.minuteRows('abc', '20261228'));
    await assert.rejects(() => data.minuteRows('005930', '2026-12-28'));
});

test('최고값 계산: 행에 amount(백만원)가 있으면 그대로 쓰고(LS), 없으면 종가 × 거래량(키움)을 쓴다', () => {
    const minutes = createWatchlistMinutes({ directory: fs.mkdtempSync(path.join(os.tmpdir(), 'lsm-')) });
    const ls = minutes.maximaOf([{ cntr_tm: '20261228090000', amount: 1200 }, { cntr_tm: '20261228090100', amount: 300 }]);
    assert.deepEqual(ls, [1200, 1500, 1500, 1500, 1500]); // 1 · 2 · 3 · 5 · 10분 묶음(08:00 기준)
    const kiwoom = minutes.maximaOf([{ cntr_tm: '20261228090000', cur_prc: '1000', trde_qty: '5000' }]);
    assert.equal(kiwoom[0], 5);
});
