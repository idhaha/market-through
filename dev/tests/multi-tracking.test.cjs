'use strict';
// 멀티 트래킹 창 서버(2026-12-08, multi-tracking.js, docs/MULTI_TRACKING_POLICY.md):
//  - 저장 파일만 읽고 증권사를 부르지 않는다(장중 · 장 마감 뒤 · 주말 시계).
//  - 로그인한 사용자 누구나, 여는 토큰(5분 · 한 번) → 창 토큰. 테마 · 순서 변경은 종목 구성을 바꾸지 않는다.
// 저장소는 모두 실제 모듈에 임시 폴더를 준다.
const assert = require('node:assert/strict'), express = require('express');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { createMultiTracking } = require('../../multi-tracking');
const { createStrengthService } = require('../../strength-service');
const { createKiwoomMinuteStore } = require('../../kiwoom-minute-store');
const { createSupplyService } = require('../../supply-service');
const { createBrokerStockSupply } = require('../../broker-stock-supply');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-tracking-'));
const clock = { t: Date.parse('2026-12-08T10:30:20+09:00') };
const at = text => Date.parse(text + '+09:00');
const now = () => clock.t;
const brokerCalls = [];
const refuse = async (...args) => { brokerCalls.push(args[0]); throw new Error('증권사를 불렀습니다'); };
const http = { get: refuse, post: refuse };
const closed = new Set(['2026-12-06', '2026-12-12', '2026-12-13']);
const openDate = day => !closed.has(day);

const minuteStore = createKiwoomMinuteStore({ directory: path.join(root, 'kiwoom-minute') });
const strength = createStrengthService({ http, getToken: refuse, directory: path.join(root, 'kiwoom-strength'), now, openDate });
const supply = createSupplyService({ directory: path.join(root, 'supply'), http, getToken: refuse, now, resolveStock: refuse, pause: async () => {}, log: () => {} });
const kis = createBrokerStockSupply({ broker: 'kis', directory: path.join(root, 'kis-supply'), http, supply, now, getToken: refuse,
    credentials: () => ({ domain: 'https://broker.test', appKey: 'x', secretKey: 'x' }), pause: async () => {}, log: () => {} });
supply.store.configure([
    { code: '005930', name: '삼성전자', theme: '반도체', keep: true },
    { code: '000660', name: 'SK하이닉스', theme: '반도체' },
    { code: '035420', name: 'NAVER' }
], 0);

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// 오늘 체결강도(장중 파일): [종류, 시각, 값, 현재가, 거래량]
const live = (day, code, rows) => write(path.join(root, 'kiwoom-strength-live', day, code + '_AL.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n{"쓰다 끊긴 줄');
live('2026-12-08', '005930', [['x', '20261208075900', 90, 70000, 1], ['x', '20261208090100', 101.5, 70100, 10], ['p', '20261208102900', 98.2, 70300, 20], ['c', 629]]);
// 지난날 확정 체결강도
const confirmed = (day, code, points) => write(path.join(root, 'kiwoom-strength', code, day + '.json.gz'), zlib.gzipSync(JSON.stringify({ code, day, exchange: 'AL', points })));
const point = (day, hhmm, value, price) => ({ time: day.replaceAll('-', '') + hhmm + '00', value, price, volume: 1 });
confirmed('2026-12-07', '005930', [point('2026-12-07', '0901', 110, 69000), point('2026-12-07', '1500', 95, 69500)]);
confirmed('2026-12-04', '005930', [point('2026-12-04', '0901', 105, 68000)]);
// 지난날 1분봉(12-07만): 시 · 고 · 저 · 종, 키움 원본처럼 부호가 붙은 글자
const candle = (time, o, h, l, c) => ({ cntr_tm: time, open_pric: '+' + o, high_pric: '+' + h, low_pric: '-' + l, cur_prc: '-' + c, trde_qty: '1', pred_pre: '0', pred_pre_sig: '3' });
minuteStore.save('005930_AL', '20261207', [candle('20261207090100', 69000, 69200, 68900, 69100), candle('20261207090000', 68800, 69000, 68700, 69000), candle('20261207153000', 69900, 70100, 69800, 70000), candle('20261207195900', 70900, 71100, 70800, 71000)], '20261204');
// 한투 수급
const flows = (day, hhmm, foreign, institution, program) => kis.store.merge('005930', { t: at(`${day}T${hhmm}:00`), foreign, institution, program, foreign_at: at(`${day}T${hhmm}:00`) });
flows('2026-12-07', '10:00', 100, -50, 30);
flows('2026-12-08', '09:35', 200, 0, 40);
flows('2026-12-08', '10:10', 300, -70, 60);

const tracking = createMultiTracking({
    supply: { get store() { return supply.store; }, configure: (...args) => supply.configure(...args) },
    supplyMinute: query => kis.query(query), supplyDays: code => kis.store.dates(code),
    strength, minuteStore, openDate, openDelays: () => ({}), settingsFile: () => path.join(root, 'user_settings_autosaved.json'),
    daily: { saved: symbol => symbol === '005930_AL' ? { through: '20261207', rows: [{ dt: '20261204', open_pric: '+100', cur_prc: '-110' }, { dt: '20261207', open_pric: '120', cur_prc: '130' }] } : null },
    session: req => sessions[req.headers.cookie] || null, now
});
const sessions = { 'sid=admin': { email: 'admin@x' }, 'sid=user': { email: 'user@x' } };

(async () => {
    const app = express(); app.use(express.json());
    // server.js와 같은 순서: 토큰 요청이면 토큰으로, 아니면 쿠키로 로그인 확인
    app.use('/api', (req, res, next) => {
        if (tracking.handles(req)) return tracking.authorize(req, res, next);
        const user = sessions[req.headers.cookie]; if (!user) return res.status(401).json({ error: '로그인 필요' });
        req.authUser = user; next();
    });
    tracking.mount(app);
    app.get('/api/other', (req, res) => res.json({}));
    const server = app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
    const call = async (url, { cookie, token, launch, body } = {}) => {
        const response = await fetch(base + url, { method: body || launch ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
            headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(token ? { 'X-MT-Token': token } : {}), ...(launch ? { 'X-MT-Launch': launch } : {}) } });
        return { status: response.status, body: await response.json() };
    };
    const admin = { cookie: 'sid=admin' };
    const get = async url => { const r = await call(url, admin); assert.equal(r.status, 200, url + ' ' + JSON.stringify(r.body)); return r.body; };
    try {
        // ---- 권한과 창 토큰
        for (const url of ['/api/multi-tracking/overview', '/api/multi-tracking/data?date=2026-12-08&codes=005930'])
            assert.equal((await call(url, { cookie: 'sid=user' })).status, 200, '일반 사용자도 읽음');
        const userLaunch = (await call('/api/multi-tracking/window', { cookie: 'sid=user', body: {} })).body.token;
        const userToken = (await call('/api/multi-tracking/window-exchange', { launch: userLaunch })).body.token;
        assert.equal((await call('/api/multi-tracking/overview', { token: userToken })).status, 200, '일반 사용자 창 토큰');
        assert.equal((await call('/api/multi-tracking/window-status', { ...{ cookie: 'sid=admin' }, body: { token: userLaunch } })).body.connected, false, '남의 창 상태는 알 수 없음');
        assert.equal((await call('/api/multi-tracking/window', { body: {} })).status, 401, '로그인하지 않으면 못 씀');
        assert.equal((await call('/api/multi-tracking/overview')).status, 401);
        const launch = (await call('/api/multi-tracking/window', { ...admin, body: {} })).body.token;
        assert.equal((await call('/api/multi-tracking/overview', { token: launch })).status, 401, '여는 토큰은 바로 못 씀');
        assert.equal((await call('/api/multi-tracking/window-status', { ...admin, body: { token: launch } })).body.connected, false);
        const token = (await call('/api/multi-tracking/window-exchange', { launch })).body.token;
        assert.match(token, /^[a-f0-9]{64}$/);
        assert.equal((await call('/api/multi-tracking/window-exchange', { launch })).status, 401, '여는 토큰은 한 번');
        assert.equal((await call('/api/multi-tracking/overview', { token })).status, 200);
        assert.equal((await call('/api/other', { token })).status, 401, '창 토큰은 다른 API에 못 씀');
        assert.equal((await call('/api/multi-tracking/window', { token, body: {} })).status, 401, '창 토큰으로 새 창 토큰을 못 만듦');
        assert.equal((await call('/api/multi-tracking/window-status', { ...admin, body: { token: launch } })).body.connected, true);
        const late = (await call('/api/multi-tracking/window', { ...admin, body: {} })).body.token;
        clock.t += 5 * 60000;
        assert.equal((await call('/api/multi-tracking/window-exchange', { launch: late })).status, 401, '5분 지난 여는 토큰');
        clock.t -= 5 * 60000;

        // ---- 순위 기억: 코드 정리 · 20개 · 합치기
        let view = await get('/api/multi-tracking/overview');
        assert.deepEqual(view.rank.items, []);
        tracking.setRank('turnover', [{ stk_cd: 'A005930', stk_nm: '삼성전자' }, { stk_cd: '123456_AL', stk_nm: '미등록A' }, { stk_cd: '', stk_nm: '빈 값' }]);
        tracking.setRank('views', [{ stk_cd: '222222', stk_nm: '미등록B' }, { stk_cd: '005930_NX', stk_nm: '삼성전자' }]);
        tracking.setRank('views', []); // 빈 응답은 이전 순위를 지우지 않는다
        view = await get('/api/multi-tracking/overview');
        assert.deepEqual(view.rank.items.map(i => [i.code, i.turnover, i.views, i.registered]),
            [['005930', 1, 2, true], ['123456', 2, null, false], ['222222', null, 1, false]]);
        tracking.setRank('turnover', Array.from({ length: 30 }, (_, i) => ({ stk_cd: String(100000 + i), stk_nm: 'n' })));
        assert.equal((await get('/api/multi-tracking/overview')).rank.items.filter(i => i.turnover).length, 20);
        assert.deepEqual(view.stocks.map(s => [s.code, s.theme, s.keep]), [['005930', '반도체', true], ['000660', '반도체', false], ['035420', '', false]]);
        assert.deepEqual(view.dates, ['2026-12-04', '2026-12-07'], '지난 거래일만');
        assert.equal(view.today, '2026-12-08'); assert.equal(view.live, true); assert.equal(view.trading, true);

        // ---- 장중: 오늘은 분 현재가 선
        const today = (await get('/api/multi-tracking/data?date=2026-12-08&codes=005930,000660,123456')).stocks;
        assert.deepEqual(today['005930'].price, { type: 'line', rows: [[541, 70100], [629, 70300]] });
        assert.deepEqual(today['005930'].strength, [[541, 101.5], [629, 98.2]]);
        assert.deepEqual(today['005930'].supply.find(r => r[0] === 575).slice(1), [200, 0, 40]);
        assert.deepEqual(today['005930'].supply.find(r => r[0] === 610).slice(1), [300, -70, 60]);
        assert.ok(today['005930'].supply.every(r => r[0] < 630), '지금 분은 아직 보이지 않음');
        for (const code of ['000660', '123456']) assert.deepEqual(today[code], { base: null, cell: { s: null, p: null }, axis: { s: null, p: null }, price: { type: 'line', rows: [] }, strength: [], supply: [] });
        // 바뀐 분만
        const part = (await get('/api/multi-tracking/data?date=2026-12-08&codes=005930&since=600')).stocks['005930'];
        assert.deepEqual(part.price.rows, [[629, 70300]]); assert.ok(part.supply.every(r => r[0] >= 600));
        // 장중에 파일에 줄이 늘면 다음 조회에 바로 보인다
        fs.appendFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-08', '005930_AL.jsonl'), '\n' + JSON.stringify(['p', '20261208103000', 99, 70400, 30]) + '\n');
        assert.deepEqual((await get('/api/multi-tracking/data?date=2026-12-08&codes=005930&since=630')).stocks['005930'].price.rows, [[630, 70400]]);

        // ---- 지난날: 캔들 파일이 있으면 캔들(시 · 고 · 저 · 종), 없으면 체결강도 현재가 선
        const monday = (await get('/api/multi-tracking/data?date=2026-12-07&codes=005930')).stocks['005930'];
        assert.deepEqual(monday.price, { type: 'candle', rows: [[540, 68800, 69000, 68700, 69000], [541, 69000, 69200, 68900, 69100], [930, 69900, 70100, 69800, 70000], [1199, 70900, 71100, 70800, 71000]] });
        assert.deepEqual(monday.strength, [[541, 110], [900, 95]]);
        assert.deepEqual(monday.supply.find(r => r[0] === 600).slice(1), [100, -50, 30]);
        const friday = (await get('/api/multi-tracking/data?date=2026-12-04&codes=005930')).stocks['005930'];
        assert.deepEqual(friday.price, { type: 'line', rows: [[541, 68000]] });
        assert.deepEqual(friday.supply, [], '그날 수급 파일이 없으면 빈 값');

        // ---- 잘못된 조건
        for (const query of ['date=2026-12-09&codes=005930', 'date=bad&codes=005930', 'date=2026-12-08&codes=', 'date=2026-12-08&codes=../x',
            'date=2026-12-08&codes=005930&since=x', 'date=2026-12-08&codes=' + Array.from({ length: 21 }, (_, i) => 100000 + i).join(',')])
            assert.equal((await call('/api/multi-tracking/data?' + query, admin)).status, 400, query);

        // ---- 장 마감 뒤 · 주말 시계
        clock.t = at('2026-12-08T21:00:00');
        view = await get('/api/multi-tracking/overview');
        assert.equal(view.live, false); assert.equal(view.trading, true);
        assert.equal((await get('/api/multi-tracking/data?date=2026-12-08&codes=005930')).stocks['005930'].price.type, 'line', '당일 밤은 선 그대로');
        clock.t = at('2026-12-12T11:00:00');
        view = await get('/api/multi-tracking/overview');
        assert.equal(view.live, false); assert.equal(view.trading, false);
        assert.ok(view.dates.includes('2026-12-08') && !view.dates.includes('2026-12-06'), JSON.stringify(view.dates));
        const saturday = (await get('/api/multi-tracking/data?date=2026-12-07&codes=005930')).stocks['005930'];
        assert.equal(saturday.price.type, 'candle');

        // ---- 장 시작(08:00) 전 · 휴장일에는 직전 장이 기준일이다(2026-12-09)
        for (const [time, expected] of [['2026-12-08T07:59:00', '2026-12-07'], ['2026-12-08T08:00:00', '2026-12-08'], ['2026-12-08T21:00:00', '2026-12-08'],
            ['2026-12-09T00:05:00', '2026-12-08'], ['2026-12-07T07:00:00', '2026-12-04'], ['2026-12-09T08:00:00', '2026-12-08'], ['2026-12-12T11:00:00', '2026-12-08'], ['2026-12-13T09:00:00', '2026-12-08']]) {
            clock.t = at(time);
            assert.equal((await get('/api/multi-tracking/overview')).sessionDay, expected, time);
        }

        // 오늘 첫 자료가 들어오면 그때 오늘로 넘어간다
        fs.mkdirSync(path.join(root, 'kiwoom-strength-live', '2026-12-09'), { recursive: true });
        fs.writeFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-09', '005930_AL.jsonl'), JSON.stringify(['p', '20261209080000', 100, 70000, 1]) + '\n');
        for (const [time, expected] of [['2026-12-09T07:59:00', '2026-12-08'], ['2026-12-09T08:01:00', '2026-12-09']]) {
            clock.t = at(time);
            assert.equal((await get('/api/multi-tracking/overview')).sessionDay, expected, time);
        }
        fs.rmSync(path.join(root, 'kiwoom-strength-live', '2026-12-09'), { recursive: true });

        // ---- 화면 설정은 메인 화면 설정 파일의 multiTracking 칸에 저장한다(2026-12-09)
        const userSettings = path.join(root, 'user_settings_autosaved.json');
        const saveSettings = (settings, who = admin) => call('/api/multi-tracking/settings', { ...who, body: { settings } });
        assert.equal((await get('/api/multi-tracking/settings')).settings, null);
        assert.equal((await saveSettings({ cols: '6' })).status, 409, '설정 파일이 없으면 만들지 않는다');
        assert.equal(fs.existsSync(userSettings), false);
        fs.writeFileSync(userSettings, JSON.stringify({ tabs: [1], contents: { a: 1 }, memoHtml: 'm', updatedAt: 5 }));
        assert.equal((await saveSettings({ cols: '6', strong: 'ge100', 'theme-colors': '{"반도체":1}' })).status, 200);
        assert.equal((await saveSettings({ tab: 'rank', strong: '' }, { token })).status, 200, '창 토큰으로도 저장');
        const kept = { cols: '6', strong: '', 'theme-colors': '{"반도체":1}', tab: 'rank' };
        assert.deepEqual((await get('/api/multi-tracking/settings')).settings, kept);
        assert.deepEqual(JSON.parse(fs.readFileSync(userSettings, 'utf8')), { tabs: [1], contents: { a: 1 }, memoHtml: 'm', updatedAt: 5, multiTracking: kept }, '다른 설정은 그대로');
                for (const bad of [{ cols: 'x' }, { unknown: '1' }, { tab: 'other' }, { cols: 6 }, { 'theme-colors': 'x'.repeat(5000) }, [], null])
            assert.equal((await saveSettings(bad)).status, 400, JSON.stringify(bad));
        // 메인 화면의 평소 저장(server.js POST /api/settings)이 이 칸을 지우지 않는다
        const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
        const from = source.indexOf("app.post('/api/settings', "), to = source.indexOf("app.post('/api/settings/memo'", from);
        let mainSave = null;
        new Function('app', 'fs', 'SETTINGS_FILE', 'writeJsonAtomically', 'console', source.slice(from, to))(
            { post: (url, handler) => { mainSave = handler; } }, fs, userSettings, (file, value) => fs.writeFileSync(file, JSON.stringify(value)), { log() {}, error() {} });
        mainSave({ body: { tabs: [2], contents: {}, multiTracking: { cols: '1' }, updatedAt: 9 } }, { json() {}, status: () => ({ json() {} }) });
        const afterMain = JSON.parse(fs.readFileSync(userSettings, 'utf8'));
        assert.deepEqual([afterMain.tabs, afterMain.multiTracking], [[2], kept], '메인 화면 저장 뒤에도 남는다');
        assert.equal((await saveSettings({ trend: 'up', mas: '3', map: '20', bars: '5', hits: '3' })).status, 200, '추세 설정은 저장된다');
        assert.equal((await saveSettings({ method: 'C', rates: '0.25', ratep: '0.4' })).status, 200, 'C 방식 설정은 저장된다');
        assert.equal((await saveSettings({ pins: '100010,100011' })).status, 200, '핀 목록은 저장된다');
        assert.equal((await saveSettings({ pins: '' })).status, 200, '핀을 모두 풀면 빈 값');
        for (const bad of [{ trend: 'sideways' }, { mas: '1' }, { mas: '21' }, { map: '' }, { bars: '51' }, { hits: '0' }, { unit: 'won' }, { method: 'D' }, { rates: '5' }, { ratep: '-1' }, { rates: '0.123' }, { gap: '0' }, { gap: '61' }, { step: '0' }, { step: '31' }, { angles: '12' }, { anglep: '65' }, { angle: '15' }, { pins: 'abc' }, { pins: '100010,' }])
            assert.equal((await saveSettings(bad)).status, 400, JSON.stringify(bad));

        // ---- 이평선 재료: 저장된 일봉만, 필요한 날까지 없으면 503
        clock.t = at('2026-12-08T10:30:20');
        const ma = query => call('/api/multi-tracking/day-ma?' + query, { token });
        const bars = await ma('target=stock:005930&from=20261208&to=20261208');
        assert.deepEqual([bars.status, bars.body.through, bars.body.rows], [200, '20261207', [['20261204', 100, 110], ['20261207', 120, 130]]]);
        assert.equal((await ma('target=stock:000660&from=20261208&to=20261208')).status, 503, '저장분 없음');
        clock.t = at('2026-12-09T10:00:00');
        assert.equal((await call('/api/multi-tracking/day-ma?target=stock:005930&from=20261209&to=20261209', admin)).status, 503, '전날 일봉이 아직 없으면 그리지 않게');
        clock.t = at('2026-12-08T10:30:20');
        assert.equal((await ma('target=index:kospi&from=20261208&to=20261208')).status, 400);

        // ---- 테마 · 순서: 구성은 그대로, 계속 저장 표시 유지
        clock.t = at('2026-12-08T10:31:00');
        const arrange = body => call('/api/multi-tracking/arrange', { ...admin, body });
        const revision = (await get('/api/multi-tracking/overview')).revision;
        for (const order of [['005930', '000660'], ['005930', '000660', '035420', '123456'], ['005930', '005930', '000660'], ['005930', '000660', '123456']])
            assert.equal((await arrange({ revision, order, themes: {} })).status, 400, order.join());
        const moved = await call('/api/multi-tracking/arrange', { token, body: { revision, order: ['035420', '005930', '000660'], themes: { '035420': '인터넷' } } });
        assert.equal(moved.status, 200, JSON.stringify(moved.body));
        assert.deepEqual(moved.body.stocks.map(s => [s.code, s.name, s.theme, s.keep]),
            [['035420', 'NAVER', '인터넷', false], ['005930', '삼성전자', '반도체', true], ['000660', 'SK하이닉스', '반도체', false]]);
        assert.equal((await arrange({ revision, order: ['005930', '000660', '035420'], themes: {} })).status, 409, '다른 창에서 바뀐 뒤');
        assert.equal((await arrange({ revision, order: ['005930'], themes: {} })).status, 409);
        const cleared = await arrange({ revision: moved.body.revision, order: ['035420', '005930', '000660'], themes: { '035420': '' } });
        assert.equal(cleared.body.stocks[0].theme, '');

        // ---- strength.stored는 서비스의 실시간 상태를 만들지 않는다
        assert.equal(strength._states.size, 0);
        assert.deepEqual(strength.stored('../etc', '2026-12-08'), []);
        assert.deepEqual(brokerCalls, [], '증권사를 부르지 않는다');
        // ---- C 방식(2026-12-13): 지난 날 마감 축 높이(중앙값)와 장중 성장 곡선. 체결강도는 값 + 100, 수급은 세 선 + 0(수량)
        assert.deepEqual(today['005930'].axis, { s: 15, p: 150 }, '12-07 체결강도 95~110(15) · 수급 -50~100(150), 12-04 체결강도 100~105(5) → 큰 쪽 중앙값');
        assert.deepEqual(today['000660'].axis, { s: null, p: null }, '지난 자료가 없으면 없음');
        // 전일 종가(2026-12-18): 그 날 바로 앞 저장 일봉의 종가(부호 제거). 일봉이 없으면 null
        assert.equal(today['005930'].base, 70000, '12-08의 전일 종가는 12-07 15:30 분봉 종가(애프터 20:00의 71000이 아니다)');
        assert.equal(today['000660'].base, null, '전날 분봉이 없으면 전일 종가도 없음');
        const todayBody = await get('/api/multi-tracking/data?date=2026-12-08&codes=005930');
        assert.deepEqual(todayBody.curve, { s: null, p: null }, '지난날 표본이 5개 미만이면 곡선은 없다');
        assert.equal((await get('/api/multi-tracking/data?date=2026-12-07&codes=005930')).curve, null, '지난 날을 볼 때는 곡선이 필요 없다');
        console.log('multi-tracking: 모든 확인 통과');
    } finally { server.close(); kis.stop(); strength.stop(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exit(1); });

// ---- 시작 간격은 시계 기준(2026-12-11): 빈 분이 있어도 마지막 시각에서 간격분씩 거슬러 확인한다
{
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'multi-tracking.js'), 'utf8').replace(/\r/g, '');
    const take = name => source.match(new RegExp('\\n    function ' + name + '\\([\\s\\S]*?\\n    }\\n'))[0];
    const { slopeOf } = new Function('days', 'overview', take('checkAt') + take('passed') + take('slopeOf') + 'return { slopeOf };')(['d'], { live: false });
    // 17~27분은 내리다가 오른 구간, 0~16분은 계속 오른다. 18~24분 값이 비어 있다.
    const rows = [[0, 0], [1, 1], [7, 7], [10, 10], [17, 17], [25, 5], [26, 6], [27, 7]];
    const up = (step, bars, hits) => slopeOf(rows, row => row[1], 1, 7, 0, step, bars, hits, 1);
    // 시계 기준 확인 시점: 27 · 17 · 7분 → 구간 17(값)~27은 내림, 10~17 오름, 0~7 오름
    assert.equal(up(10, 3, 2), true);
    assert.equal(up(10, 3, 3), false);
    // 점(2026-12-12): 통과하면 맞은 봉을 시간순으로 놓고 y번째 봉 하나에만 점을 남긴다. 확인 시점 27 · 17 · 7 중 오른 것은 17(10~17)과 7(0~7)이므로 2회째는 시간순 17분
    const marks = [];
    assert.equal(slopeOf(rows, row => row[1], 1, 7, 0, 10, 3, 2, 1, marks), true);
    assert.deepEqual(marks, [17], '1회째(7분)는 찍지 않고 2회째(17분)만');
    const none = [];
    assert.equal(slopeOf(rows, row => row[1], 1, 7, 0, 10, 3, 3, 1, none), false);
    assert.deepEqual(none, [], '통과하지 못하면 점이 없다');
    const rising = [[0, 0], [5, 5], [10, 10], [15, 15], [20, 20]], three = [];
    assert.equal(slopeOf(rising, row => row[1], 1, 5, 0, 5, 3, 2, 1, three), true);
    assert.deepEqual(three, [15], '20 · 15 · 10 모두 맞으면 시간순 2번째 15');
    console.log('multi-tracking: 시작 간격 시계 기준 확인 통과');
}

// ---- C 방식(2026-12-13): 값 범위 대비 기울기와 장중 축 추정
{
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'multi-tracking.js'), 'utf8').replace(/\r/g, '');
    const take = name => source.match(new RegExp('\\n    function ' + name + '\\([\\s\\S]*?\\n    }\\n'))[0];
    const make = curve => new Function('days', 'overview', 'curve', 'OPEN', take('checkAt') + take('passed') + take('slopeAxis') + take('growth') + take('axisSpan') + 'return { slopeAxis, axisSpan };')(['d'], { live: false }, curve, 480);
    const { slopeAxis, axisSpan } = make(null);
    const rising = Array.from({ length: 21 }, (_, i) => [i, i]); // 분당 1 상승
    // 축 높이 100이면 분당 1%
    assert.equal(slopeAxis(rising, row => row[1], 100, 5, 0.5, 1, 1, 1, 1), true, '1%/분 ≥ 0.5');
    assert.equal(slopeAxis(rising, row => row[1], 100, 5, 2, 1, 1, 1, 1), false, '1%/분 < 2');
    assert.equal(slopeAxis(rising, row => row[1], 100, 5, 0, 1, 1, 1, 1), true, '0이면 조금이라도 오름');
    assert.equal(slopeAxis(rising, row => row[1], 100, 5, 0.5, 1, 1, 1, -1), false, '하락 조건에 상승은 아니다');
    assert.equal(slopeAxis(rising, row => row[1], 1000, 5, 0.5, 1, 1, 1, 1), false, '축이 10배 크면 분당 0.1%(같은 움직임도 평평하게 보인다)');
    const marks = [];
    assert.equal(slopeAxis(rising, row => row[1], 100, 5, 0.5, 5, 3, 2, 1, marks), true);
    assert.deepEqual(marks, [15], '확인 20 · 15 · 10 모두 맞으면 시간순 2번째 15');
    assert.equal(slopeAxis(rising, row => row[1], null, 5, 0.5, 1, 1, 1, 1), false, '축 높이를 모르면 판정하지 않는다');
    // 축 높이: 체결강도는 값 + 100, 수급은 프로그램 · 외국인 · 기관 + 0(0은 빈 값)
    assert.equal(axisSpan({ strength: [[500, 90], [510, 120]] }, 's', false), 30);
    assert.equal(axisSpan({ strength: [[500, 130], [510, 120]] }, 's', false), 30, '100이 아래 끝');
    assert.equal(axisSpan({ strength: [], supply: [[500, 10, -20, 5], [510, 0, 0, 8]] }, 'p', false), 30);
    assert.equal(axisSpan({ strength: [] }, 's', false), null, '값이 없으면 없음');
    // 장중 추정: 그 시각까지 축이 마감 축의 g만큼이면 (지난 폭이 있을 때) 현재 + (1 − g) × 지난 폭, 없으면 현재 ÷ g(g는 0.2 아래로 내리지 않는다)
    const curve = { s: Array.from({ length: 73 }, (_, k) => k === 3 ? 0.5 : k === 4 ? 0.1 : 1), p: null };
    const grown = make(curve).axisSpan, part = { strength: [[500, 90], [510, 120]], axis: { s: 40, p: null } };
    assert.equal(grown(part, 's', true), 30 + 0.5 * 40, '510분은 g = 0.5');
    assert.equal(grown({ strength: part.strength }, 's', true), 60, '지난 폭이 없으면 30 ÷ 0.5');
    assert.equal(grown({ strength: [[500, 90], [520, 120]] }, 's', true), 150, 'g = 0.1은 0.2로 막는다');
    assert.equal(grown(part, 's', false), 30, '마감 뒤 · 지난날은 그날 축 그대로');
    assert.equal(grown({ strength: [[500, 90], [510, 120]], supply: [] }, 'p', true), null, '자료 없음');
    console.log('multi-tracking: C 방식 확인 통과');
}
