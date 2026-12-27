'use strict';
// 멀티 차트 창 화면(2026-12-27, 멀티 트래킹과 같은 화면 · 전고 돌파 표의 종목 · 달력 동기화): 실제 서버 모듈 · 저장소(임시 폴더) · public 화면을 Chrome에서 확인한다. 증권사는 부르지 않는다.
// 화면을 눈으로 보려면 MT_SHOT=<폴더>를 주면 그림 파일을 남긴다.
const assert = require('node:assert/strict'), express = require('express'), { chromium } = require('playwright');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { createMultiTracking } = require('../../multi-tracking');
const { createStrengthService } = require('../../strength-service');
const { createKiwoomMinuteStore } = require('../../kiwoom-minute-store');
const { createSupplyService } = require('../../supply-service');
const { createBrokerStockSupply } = require('../../broker-stock-supply');

const publicDir = path.join(__dirname, '..', '..', 'public');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-tracking-ui-'));
const at = text => Date.parse(text + '+09:00');
const clock = { t: at('2026-12-08T14:30:20') };
const now = () => clock.t;
// 장중 오늘 칸의 가로 폭(분): 지금(14:30) + 1시간을 10분 단위로 올린 15:30까지, 08:00부터 450분(2026-12-09). 지난날 · 장 마감 뒤는 720.
const WIDTH = 450;
const brokerCalls = [];
const refuse = async (...args) => { brokerCalls.push(args[0]); throw new Error('증권사를 불렀습니다'); };
const http = { get: refuse, post: refuse };
const openDate = day => ![0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
const minuteStore = createKiwoomMinuteStore({ directory: path.join(root, 'kiwoom-minute') });
const strength = createStrengthService({ http, getToken: refuse, directory: path.join(root, 'kiwoom-strength'), now, openDate });
const supply = createSupplyService({ directory: path.join(root, 'supply'), http, getToken: refuse, now, resolveStock: refuse, pause: async () => {}, log: () => {} });
const kis = createBrokerStockSupply({ broker: 'kis', directory: path.join(root, 'kis-supply'), http, supply, now, getToken: refuse,
    credentials: () => ({ domain: 'https://broker.test', appKey: 'x', secretKey: 'x' }), pause: async () => {}, log: () => {} });
// 25종목(요청 묶음 20 초과) · 테마 3개와 테마 없음
const themes = ['반도체', '반도체', '반도체', '반도체', '반도체', '2차전지', '2차전지', '2차전지', '조선', '조선'];
const stocks = Array.from({ length: 8 }, (_, i) => ({ code: String(100001 + i), name: '시험종목' + (i + 1), ...(i < 2 ? { market: i ? 'Q' : 'K' } : {}), ...(themes[i] ? { theme: themes[i] } : {}), keep: i === 0 }));
supply.store.configure(stocks, 0);

const hm = minute => String(Math.floor(minute / 60)).padStart(2, '0') + String(minute % 60).padStart(2, '0');
const wave = (minute, seed) => Math.sin(minute / 37 + seed) + Math.sin(minute / 11 + seed * 3) / 3;
function fill(day, code, seed, last) {
    const stamp = day.replaceAll('-', '');
    const points = [];
    for (let m = 480; m <= last; m++) points.push({ time: stamp + hm(m) + '00', value: Math.round((100 + 25 * wave(m, seed)) * 10) / 10, price: Math.round(50000 + 900 * wave(m, seed + 1)), volume: m });
    if (day === '2026-12-08') {
        const file = path.join(root, 'kiwoom-strength-live', day, code + '_AL.jsonl');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, points.map(p => JSON.stringify(['p', p.time, p.value, p.price, p.volume])).join('\n') + '\n');
    } else {
        const file = path.join(root, 'kiwoom-strength', code, day + '.json.gz');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ code, day, exchange: 'AL', points })));
        minuteStore.save(code + '_AL', stamp, points.map(p => ({ cntr_tm: p.time, open_pric: String(p.price), cur_prc: String(p.price + (p.volume % 3 - 1) * 100), high_pric: String(p.price + 200), low_pric: String(p.price - 200), trde_qty: '1' })), null);
    }
    const flows = [];
    for (let m = 570; m <= last; m += 5) flows.push({ t: at(day + 'T' + hm(m).replace(/(\d\d)(\d\d)/, '$1:$2') + ':00'),
        foreign: Math.round(40000 * wave(m, seed + 2)), institution: Math.round(25000 * wave(m, seed + 4)), program: Math.round(30000 * wave(m, seed + 6)) });
    kis.store.mergeMany(code, flows);
}
stocks.slice(0, 7).forEach((stock, i) => { // 마지막 종목은 자료 없음
    fill('2026-12-04', stock.code, i, 1200); fill('2026-12-07', stock.code, i + 1, 1200); fill('2026-12-08', stock.code, i + 2, 870);
});


const session = req => /sid=admin/.test(req.headers.cookie || '') ? { email: 'admin@x' } : null;
// 전고 돌파 표와 같은 상태를 흉내 낸다(서버의 breakoutChart와 같은 인터페이스)
const state = { date: '', rev: 1, hidden: new Set(), manual: [] };
const table = { '': ['100001', '100002', '100003', '100004'], '2026-12-07': ['100005', '100006'] };
const nameOf = code => '시험종목' + (code - 100000);
const themeOf = code => code <= 100002 ? '반도체' : code <= 100004 ? '2차전지' : '';
const calls = [];
const breakout = {
    view: () => ({ date: state.date, rev: state.rev, grp: '074', days: 10, etf: false }),
    setDate: date => { calls.push(['date', date]); if (date !== state.date) { state.date = date; state.rev++; } return breakout.view(); },
    list: async () => ({ stocks: [...table[state.date].filter(code => !state.hidden.has(code)).map(code => ({ code, name: nameOf(+code), market: 'K', theme: themeOf(+code), manual: false })), ...state.manual.filter(code => !table[state.date].includes(code)).map(code => ({ code, name: nameOf(+code), market: 'K', theme: '', manual: true }))],
        source: state.date ? 'snapshot' : 'live', message: '', hidden: state.hidden.size }),
    hide: code => { calls.push(['hide', code]); state.hidden.add(code); state.manual = state.manual.filter(item => item !== code); state.rev++; return breakout.view(); },
    addManual: code => { calls.push(['manual', code]); if (!state.manual.includes(code)) state.manual.push(code); state.rev++; return breakout.view(); },
    removeManual: code => { calls.push(['unmanual', code]); state.manual = state.manual.filter(item => item !== code); state.rev++; return breakout.view(); }
};
const userSettings = path.join(root, 'user_settings_autosaved.json');
fs.writeFileSync(userSettings, JSON.stringify({ tabs: [], contents: {} }));
const tracking = createMultiTracking({
    supply: { get store() { return supply.store; }, configure: (...args) => supply.configure(...args) },
    supplyMinute: query => kis.query(query), supplyDays: code => kis.store.dates(code),
    strength, minuteStore, openDate, session, now, settingsFile: () => userSettings, marketsOf: () => ({}), breakout,
    searchStocks: async query => [{ code: '100006', name: '시험종목6' }, { code: '100007', name: '시험종목7' }].filter(stock => stock.name.includes(query))
});

(async () => {
    const app = express(); app.use(express.json());
    const requests = [];
    app.use('/api', (req, res, next) => {
        requests.push({ path: req.path, method: req.method, query: req.query });
        if (tracking.handles(req)) return tracking.authorize(req, res, next);
        const user = session(req); if (!user) return res.status(401).json({ error: '로그인 필요' });
        req.authUser = user; next();
    });
    tracking.mount(app);
    app.use(express.static(publicDir));
    const server = app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    const errors = [];
    try {
        const launch = (await (await fetch(base + '/api/multi-tracking/window', { method: 'POST', headers: { cookie: 'sid=admin', 'Content-Type': 'application/json' }, body: '{}' })).json()).token;
        const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
        await context.addInitScript(start => { const real = Date.now.bind(Date), offset = start - real(); Date.now = () => real() + offset; }, clock.t);
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error' && !/favicon|409|Failed to load resource/.test(message.text())) errors.push(message.text()); });
        await page.goto(base + '/multi-chart.html#token=' + launch);
        const tileCodes = () => page.locator('.tile').evaluateAll(list => list.map(el => el.dataset.code));
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 4 && /갱신 중/.test(document.getElementById('main').dataset.state));
        // 1. 화면 구성: 순위 · 추세 조작은 없고, 달력 · 당일 · 더 불러오기 · 수동 종목 입력은 있다
        assert.equal(await page.title(), '멀티 차트');
        assert.deepEqual(await tileCodes(), ['100001', '100002', '100003', '100004']);
        assert.deepEqual(await page.locator('.group h2 span:first-child').allTextContents(), ['반도체', '2차전지']);
        for (const id of ['chartDateBtn', 'today', 'more', 'addPin']) assert.equal(await page.isVisible('#' + id), true, id + ' 보임');
        for (const selector of ['[data-tab]', '#trend', '#rankView']) assert.equal(await page.locator(selector).first().isVisible(), false, selector + ' 숨김');
        assert.equal(await page.locator('.tile .grip').count(), 0, '끌어서 옮기는 손잡이 없음');
        assert.equal(requests.some(r => r.path === '/multi-tracking/overview'), false, '순위용 overview는 부르지 않는다');
        // 2. 종목 숨김: 서버 상태에서 빠지고 화면에서도 사라진다
        await page.locator('.tile[data-code="100004"] .hide').click();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3);
        assert.deepEqual(calls.at(-1), ['hide', '100004']);
        // 3. 수동 종목 입력: 이름으로 찾아 목록에서 고르면 들어간다(직접 넣은 종목 표시)
        await page.fill('#addPin', '시험종목6');
        await page.waitForFunction(() => document.querySelectorAll('#addPinList option').length === 1);
        await page.evaluate(() => { const box = document.getElementById('addPin'); box.value = '시험종목6 (100006)'; box.dispatchEvent(new Event('change')); });
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100006"]'));
        assert.deepEqual(calls.at(-1), ['manual', '100006']);
        assert.equal(await page.locator('.tile[data-code="100006"] .keep').textContent(), '직접');
        // 4. 달력: 날짜를 고르면 서버 상태가 바뀌고 그날의 종목 · 날짜로 바뀐다
        await page.fill('#chartDate', '2026-12-07');
        await page.waitForFunction(() => /2026-12-07/.test(document.getElementById('main').dataset.state));
        assert.deepEqual(calls.at(-1), ['date', '2026-12-07']);
        assert.deepEqual((await tileCodes()).sort(), ['100005', '100006'], '그날 표의 종목(직접 넣은 100006은 한 번만)');
        assert.equal(await page.isVisible('#chartDateReset'), true);
        // 5. 표 쪽에서 날짜를 바꾸면(서버 상태 변경) 3초 안에 따라온다
        breakout.setDate('');
        await page.waitForFunction(() => document.getElementById('chartDate').value === '' && document.querySelectorAll('.tile').length >= 3, null, { timeout: 8000 });
        assert.equal(await page.isVisible('#chartDateReset'), false);
        assert.equal(brokerCalls.length, 0, '증권사를 부르지 않는다: ' + JSON.stringify(brokerCalls));
        assert.deepEqual(errors, []);
    } finally { await browser.close(); server.close(); }
    console.log('ok');
})().catch(error => { console.error(error); process.exit(1); });
