// 키움 한도 초과(429) 원인 진단(2026-12-30): 조회(ka…)만 기록하고, 주문(kt…) · 토큰 발급은 건드리지 않으며, 기록이 깨져도 호출은 그대로 나간다.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { createKiwoomGates } = require('../../kiwoom-gate');
const { createKiwoomLimitDiag, callersOf, routeStore } = require('../../kiwoom-limit-diag');

function setup({ diag, limitApis = [] } = {}) {
    const axios = require('axios').create(), logs = [], seen = [];
    const d = diag === undefined ? createKiwoomLimitDiag({ log: m => logs.push(m), setTimer: () => null }) : diag;
    const gates = createKiwoomGates({ options: { perApi: 50, total: 500 }, log: m => logs.push(m), diag: d, retryDelayMs: 1 }).install(axios);
    d?.install?.(axios);
    axios.defaults.adapter = async config => {
        const api = config.headers.get?.('api-id') || config.headers['api-id'];
        seen.push(api);
        if (limitApis.includes(api)) { const error = new Error('429'); error.config = config; error.response = { status: 429, data: { return_code: 5, return_msg: '허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다.]' }, headers: {}, config }; throw error; }
        return { data: { return_code: 0, ok: api }, status: 200, statusText: 'OK', headers: {}, config };
    };
    return { axios, logs, seen, d, gates };
}
const H = api => ({ headers: { 'api-id': api, Authorization: 'Bearer T' } });

test('429가 나면 같은 TR 건수 · 호출 경로 · 종목 · 사유가 한 줄로 남는다', async () => {
    const logs0 = []; // 관문이 거절 뒤 그 칸을 1초씩 쉬므로 실제 시계로는 거절이 1초 간격이다 → 줄 간격을 길게 잡아 '몰린 거절은 한 줄'을 본다
    const { axios, logs } = setup({ limitApis: ['ka10080'], diag: createKiwoomLimitDiag({ log: m => logs0.push(m), setTimer: () => null, minGapMs: 60000 }) });
    logs.push(...[]);
    await routeStore.run({ route: 'POST /api/concentration-chart' }, async () => {
        for (const code of ['005930', '000660', '035720']) await axios.post('https://api.kiwoom.com/api/dostk/chart', { stk_cd: code }, H('ka10080')).catch(() => {});
    });
    const logsAll = logs0, line = logsAll.find(m => m.startsWith('[키움 한도 진단]') && m.includes('거절'));
    assert.ok(line, '진단 줄이 있다');
    for (const word of ['ka10080', '최근 1초', 'POST /api/concentration-chart', '허용된 요청 개수']) assert.ok(line.includes(word), word + ' 포함: ' + line);
    assert.ok(/005930|000660|035720/.test(line), '종목');
    assert.equal(logsAll.filter(m => m.startsWith('[키움 한도 진단]') && m.includes('거절')).length, 1, '2초 안의 거절은 한 줄만, 나머지는 건너뛴 건수로');
});
test('주문(kt…)과 토큰 발급은 기록하지 않고 동작도 같다', async () => {
    const { axios, logs, seen, d } = setup({ limitApis: ['kt10000'] });
    const order = await axios.post('https://api.kiwoom.com/api/dostk/ordr', { stk_cd: '005930' }, H('kt10000')).catch(error => error);
    assert.equal(order.response?.status, 429, '주문 거절은 예전처럼 그대로 위로 올라간다');
    const tokenCall = await axios.post('https://api.kiwoom.com/oauth2/token', { grant_type: 'client_credentials' }, { headers: {} });
    assert.equal(tokenCall.status, 200);
    assert.equal(d.info('https://api.kiwoom.com/api/dostk/ordr', { stk_cd: '1' }, H('kt10000')), null);
    assert.ok(!logs.some(m => m.startsWith('[키움 한도 진단]')), '진단 줄이 없다');
    assert.deepEqual(seen, ['kt10000', undefined]);
});
test('진단이 고장나도 조회 호출은 그대로 나가고 결과도 같다', async () => {
    const broken = { install() {}, sent() { throw new Error('boom'); }, limited() { throw new Error('boom'); }, flush() {}, middleware: (q, r, n) => n() };
    const { axios } = setup({ diag: broken, limitApis: ['ka10100'] });
    const ok = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: '005930' }, H('ka10001'));
    assert.equal(ok.data.ok, 'ka10001');
    const rejected = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: '005930' }, H('ka10100')).catch(error => error);
    assert.equal(rejected.response.status, 429, '거절도 예전처럼 올라간다');
});
test('10분 요약: TR별 보낸 건수 · 거절 · 1초 최대, 그 뒤 칸은 비워진다', async () => {
    const { axios, logs, d } = setup({ limitApis: ['ka10080'] });
    await Promise.all(Array.from({ length: 5 }, (_, i) => axios.post('https://api.kiwoom.com/api/dostk/chart', { stk_cd: '00000' + i }, H('ka10001'))));
    await axios.post('https://api.kiwoom.com/api/dostk/chart', { stk_cd: '005930' }, H('ka10080')).catch(() => {});
    logs.length = 0; d.flush();
    const summary = logs.find(m => m.includes('최근 10분'));
    assert.ok(summary && summary.includes('ka10001') && summary.includes('ka10080'), summary);
    logs.length = 0; d.flush();
    assert.ok(!logs.some(m => m.includes('ka10001')), '요약 뒤에는 칸이 비워진다');
});
test('호출 경로 표시: 화면 요청 안에서는 그 주소, 밖에서는 배경 작업, 호출한 파일:줄은 진단 파일을 건너뛴다', async () => {
    const { axios, d } = setup();
    let inside;
    await routeStore.run({ route: 'GET /api/x' }, async () => { inside = d.info('https://a/api/dostk/chart', { stk_cd: '1' }, H('ka10080')); });
    assert.equal(inside.route, 'GET /api/x');
    assert.equal(d.info('https://a/api/dostk/chart', { stk_cd: '1' }, H('ka10080')).route, '배경 작업');
    assert.match(callersOf(new Error().stack), /kiwoom-limit-diag\.test\.cjs:\d+/);
    assert.ok(axios);
});
