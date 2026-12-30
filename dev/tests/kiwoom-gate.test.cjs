// 키움 호출 관문(2026-11-21): 앱키마다 관문 하나, API별 칸 · 앱키 전체 한도, 주문 먼저, 한도 초과 때 그 칸만 쉼.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { createKiwoomGate, createKiwoomGates } = require('../../kiwoom-gate');

// 가짜 시계와 타이머.
function clock() {
    let t = 0; const timers = [];
    return { now: () => t, setTimer: (fn, ms) => { timers.push({ at: t + ms, fn }); timers.sort((a, b) => a.at - b.at); return timers.length; },
        async run(until) { while (timers.length && timers[0].at <= until) { const x = timers.shift(); t = x.at; x.fn(); await Promise.resolve(); } t = until; await Promise.resolve(); } };
}
test('API별 칸: 1초에 4건, 다섯 번째부터는 1초 뒤 · 다른 API는 기다리지 않는다', async () => {
    const c = clock(), g = createKiwoomGate({ key: 'main', perApi: 4, total: 100, now: c.now, setTimer: c.setTimer }), done = [];
    for (let i = 0; i < 6; i++) g.acquire('ka10001').then(() => done.push(['ka10001', c.now()]));
    g.acquire('ka10080').then(() => done.push(['ka10080', c.now()]));
    await c.run(0);
    assert.deepEqual(done.filter(([api]) => api === 'ka10001').map(([, t]) => t), [0, 0, 0, 0]);
    assert.deepEqual(done.filter(([api]) => api === 'ka10080').map(([, t]) => t), [0], '다른 API 칸은 비어 있어 바로 나간다');
    await c.run(1000);
    assert.deepEqual(done.filter(([api]) => api === 'ka10001').map(([, t]) => t), [0, 0, 0, 0, 1000, 1000]);
    assert.equal(g.stats().waited, 2);
});
test('키움이 1초 3건만 받는 API(ka10007 · ka10080 · ka10081)는 4번째부터 1초 뒤, 그 밖의 API는 그대로 4건(2026-12-30 유량=3 거절 19건)', async () => {
    const c = clock(), g = createKiwoomGate({ key: 'main', total: 100, now: c.now, setTimer: c.setTimer }), done = {};
    for (const api of ['ka10080', 'ka10007', 'ka10081', 'ka10001']) for (let i = 0; i < 5; i++) g.acquire(api).then(() => (done[api] ||= []).push(c.now()));
    await c.run(0);
    for (const api of ['ka10080', 'ka10007', 'ka10081']) assert.deepEqual(done[api], [0, 0, 0], api + ': 1초에 3건');
    assert.deepEqual(done.ka10001, [0, 0, 0, 0], '다른 API는 4건');
    await c.run(1000);
    assert.deepEqual(done.ka10080, [0, 0, 0, 1000, 1000]); assert.deepEqual(done.ka10001, [0, 0, 0, 0, 1000]);
});
test('앱키 전체 한도 · 주문(kt)은 기다리는 조회보다 먼저', async () => {
    const c = clock(), g = createKiwoomGate({ key: '28', perApi: 10, total: 3, now: c.now, setTimer: c.setTimer }), order = [];
    for (const api of ['ka10001', 'ka10001', 'ka10085', 'ka10001', 'ka10085']) g.acquire(api).then(() => order.push(api));
    g.acquire('kt10006').then(() => order.push('kt10006'));
    await c.run(0); assert.deepEqual(order, ['ka10001', 'ka10001', 'ka10085'], '전체 3건까지');
    await c.run(1000); assert.deepEqual(order.slice(3), ['kt10006', 'ka10001', 'ka10085'], '다음 1초의 첫 자리는 주문');
});
test('한도 초과(429 · 1700)를 받으면 그 API 칸만 쉬고, 1701은 앱키 전체가 쉰다', async () => {
    const c = clock(), g = createKiwoomGate({ key: 'main', perApi: 10, total: 100, cooldownMs: 1000, now: c.now, setTimer: c.setTimer }), done = [];
    assert.equal(g.report('ka10100', { status: 429, code: '1700' }), true);
    assert.equal(g.report('ka10100', { status: 200, code: '' }), false);
    g.acquire('ka10100').then(() => done.push('ka10100@' + c.now())); g.acquire('ka10001').then(() => done.push('ka10001@' + c.now()));
    await c.run(0); assert.deepEqual(done, ['ka10001@0']);
    await c.run(1000); assert.deepEqual(done, ['ka10001@0', 'ka10100@1000']);
    g.report('ka10001', { status: 429, code: '1701' }); g.acquire('ka10080').then(() => done.push('ka10080@' + c.now()));
    await c.run(1500); assert.ok(!done.some(x => x.startsWith('ka10080')), '1701이면 다른 API도 쉰다');
    await c.run(2000); assert.ok(done.includes('ka10080@2000'));
    assert.equal(g.stats().limited, 2);
});
test('앱키마다 관문이 따로: 토큰으로 앱키를 알아 자기 관문만 센다 (axios 가로채기, 실제 호출 없음)', async () => {
    const axios = require('axios').create(), logs = [], seen = [];
    const gates = createKiwoomGates({ options: { perApi: 2, total: 100 }, log: m => logs.push(m) }).install(axios);
    gates.register('28', 'TOKEN28');
    // 실제로 나가지 않는 어댑터: 받은 순서와 시각을 적고, 첫 ka10100은 한도 초과로 답한다.
    let limited = false;
    axios.defaults.adapter = async config => {
        const api = config.headers.get?.('api-id') || config.headers['api-id'], key = gates.keyOf(config.headers.get?.('authorization'));
        seen.push([key, api, Date.now()]);
        if (api === 'ka10100' && !limited) { limited = true; const error = new Error('429'); error.config = config; error.response = { status: 429, data: { return_code: 5, return_msg: '허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=ka10100]' } }; throw error; }
        return { data: { return_code: 0 }, status: 200, statusText: 'OK', headers: {}, config };
    };
    const call = (token, api) => axios.post('https://api.kiwoom.com/api/dostk/stkinfo', {}, { headers: { authorization: 'Bearer ' + token, 'api-id': api } });
    const started = Date.now();
    await Promise.all([1, 2, 3].map(() => call('MAINTOKEN', 'ka10001')).concat([1, 2].map(() => call('TOKEN28', 'ka10001'))));
    const main = seen.filter(([k]) => k === 'main').map(([, , t]) => t - started), k28 = seen.filter(([k]) => k === '28').map(([, , t]) => t - started);
    assert.equal(main.length, 3); assert.equal(k28.length, 2);
    assert.ok(Math.max(...k28) < 500, '28 앱키는 기본 앱키 줄과 상관없이 바로 나간다 ' + k28);
    assert.ok(main.sort((a, b) => a - b)[2] >= 900, '기본 앱키 세 번째 ka10001은 1초 칸이 비길 기다린다 ' + main);
    await assert.rejects(call('MAINTOKEN', 'ka10100'));
    assert.match(logs.join('\n'), /\[키움 관문\] main 앱키 ka10100 한도 초과\(429 1700\)/);
    assert.equal(gates.stats().find(g => g.key === 'main').limited, 1);
    // 토큰 발급과 키움이 아닌 곳은 관문을 지나지 않는다.
    await axios.post('https://api.kiwoom.com/oauth2/token', {}); await axios.get('https://example.test/x');
    assert.equal(gates.stats().find(g => g.key === 'main').byApi['-'], undefined);
});
test('키움이 토큰을 거부(8005)하면 그 앱키 이름과 거부된 토큰을 알린다 (2026-11-22 오라클 장애, 실제 호출 없음)', async () => {
    const axios = require('axios').create(), rejected = [];
    const gates = createKiwoomGates({ options: { perApi: 100, total: 100 } }).install(axios);
    gates.register('28', 'TOKEN28');
    gates.onTokenRejected((key, token) => rejected.push([key, token]));
    axios.defaults.adapter = async config => {
        const auth = config.headers.get?.('authorization');
        const bad = auth === 'Bearer OLD' || auth === 'Bearer TOKEN28';
        return { data: bad ? { return_code: 3, return_msg: '인증에 실패했습니다[8005:Token이 유효하지 않습니다]' } : { return_code: 0 }, status: 200, statusText: 'OK', headers: {}, config };
    };
    const call = token => axios.post('https://api.kiwoom.com/api/dostk/chart', {}, { headers: { authorization: 'Bearer ' + token, 'api-id': 'ka10080' } });
    await call('OLD'); await call('NEW'); await call('TOKEN28');
    assert.deepEqual(rejected, [['main', 'OLD'], ['28', 'TOKEN28']]);
});
test('keyOptions: 기본 앱키만 한도를 낮춘다(로컬 시험 KIWOOM_GATE_MAIN, 2026-11-30)', async () => {
    const gates = createKiwoomGates({ options: { perApi: 4, total: 12 }, keyOptions: { main: { perApi: 2, total: 4 } } });
    const done = [];
    for (let i = 0; i < 3; i++) { gates.gate('main').acquire('ka10001').then(() => done.push('main')); gates.gate('28').acquire('ka10001').then(() => done.push('28')); }
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual([done.filter(x => x === 'main').length, done.filter(x => x === '28').length], [2, 3], '기본 앱키는 1초에 API별 2건, 28 앱키는 그대로 4건');
    await new Promise(r => setTimeout(r, 1100));
    assert.equal(done.filter(x => x === 'main').length, 3);
});
test('502: 조회(ka·kt000)만 잠시 뒤 한 번 더 보내고, 주문 · 토큰 발급은 다시 보내지 않는다(2026-12-08)', async () => {
    const axios = require('axios').create(), sent = [], logs = [];
    let fail = 1;
    createKiwoomGates({ retryDelayMs: 5, log: m => logs.push(m) }).install(axios);
    axios.defaults.adapter = async config => {
        sent.push(config.headers['api-id'] || config.url);
        const status = fail > 0 ? (fail--, 502) : 200, response = { data: { return_code: 0 }, status, statusText: '', headers: {}, config, request: {} };
        if (!config.validateStatus(status)) throw Object.assign(new Error('Request failed with status code ' + status), { config, response });
        return response;
    };
    const call = (path, api, extra = {}) => axios.post('https://api.kiwoom.com' + path, {}, { headers: { authorization: 'Bearer t', ...(api ? { 'api-id': api } : {}) }, ...extra });
    const reset = n => { fail = n; sent.length = 0; };
    assert.equal((await call('/api/dostk/chart', 'ka20006')).status, 200); assert.equal(sent.length, 2, '조회는 한 번 더');
    reset(1); assert.equal((await call('/api/dostk/acnt', 'kt00018', { validateStatus: () => true })).status, 200); assert.equal(sent.length, 2, '상태를 거르지 않는 호출도 한 번 더');
    reset(2); await assert.rejects(call('/api/dostk/chart', 'ka20006'), /502/); assert.equal(sent.length, 2, '두 번째도 502면 거기서 끝');
    for (const [path, api] of [['/api/dostk/ordr', 'kt10000'], ['/api/dostk/ordr', 'kt10003'], ['/api/dostk/crdordr', 'kt10006'], ['/oauth2/token', '']]) {
        reset(1); await assert.rejects(call(path, api), /502/); assert.equal(sent.length, 1, `${path} ${api}는 다시 보내지 않는다`);
    }
    assert.ok(logs.some(m => /502/.test(m) && /ka20006/.test(m)));
});
