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
const { createWatchlistMinutes } = require('../../watchlist-minutes');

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
const state = { date: '', rev: 1, hidden: new Set(), manual: [], themes: {}, candle: '3', amount: false, alerts: new Set(), dropped: new Set() };
const table = { '': ['100001', '100002', '100003', '100004'], '2026-12-07': ['100005', '100006'] };
const nameOf = code => '시험종목' + (code - 100000);
const themeOf = code => state.themes[code] ?? (code <= 100002 ? '반도체' : code <= 100004 ? '2차전지' : '');
const calls = [];
const breakout = {
    view: () => ({ date: state.date, rev: state.rev, grp: '074', days: 10, etf: false, amount: state.amount, candle: state.candle }),
    setCandle: value => { calls.push(['candle', value]); if (value !== state.candle) { state.candle = value; state.rev++; } return breakout.view(); },
    setDate: date => { calls.push(['date', date]); if (date !== state.date) { state.date = date; state.rev++; } return breakout.view(); },
    list: async () => ({ stocks: [...table[state.date].filter(code => !state.hidden.has(code)).map(code => ({ code, name: nameOf(+code), market: 'K', theme: themeOf(+code), manual: false, dropped: state.dropped.has(code) && !state.date, detected: code === '100001' && !state.date ? { minute: 600, size: 3, kind: 'amount' } : null })), ...state.manual.filter(code => !table[state.date].includes(code)).map(code => ({ code, name: nameOf(+code), market: 'K', theme: '', manual: true }))],
        source: state.date ? 'snapshot' : 'live', message: '', hidden: state.hidden.size, alerts: state.date ? [] : [...state.alerts] }),
    ack: code => { calls.push(['ack', code]); const had = state.alerts.delete(code); if (had) state.rev++; return had; }, // 서버가 기억하는 "새로 잡힌 종목"(전고 돌파 표도 같이 쓴다)
    hide: code => { calls.push(['hide', code]); state.hidden.add(code); state.manual = state.manual.filter(item => item !== code); state.rev++; return breakout.view(); },
    setTheme: (code, theme) => { calls.push(['theme', code, theme]); state.themes[code] = theme; state.rev++; return breakout.view(); },
    addManual: code => { calls.push(['manual', code]); if (!state.manual.includes(code)) state.manual.push(code); state.rev++; return breakout.view(); },
    removeManual: code => { calls.push(['unmanual', code]); state.manual = state.manual.filter(item => item !== code); state.rev++; return breakout.view(); }
};
// 전고 돌파 표를 조회하며 남긴 분 기록(2026-12-28): 저장 자료가 없는 100008에 오늘 08:00~14:30 기록을 미리 넣어 둔다.
const minutes = createWatchlistMinutes({ directory: path.join(root, 'watchlist-minutes') });
for (let m = 540; m <= 870; m++) minutes.recordTicks('20261208', m, [{ code: '100008', price: 30000 + Math.round(300 * wave(m, 5)), high: 30500, low: 29500, qty: (m - 539) * 1000, amount: (m - 539) * 30, strength: 100 + Math.round(20 * wave(m, 6)) }]);
minutes.recordProgram('20261208', '100008', [{ tm: '143000', prm_netprps_amt: '+500' }, { tm: '120000', prm_netprps_amt: '-300' }], 870);
// 등록 종목(100001)도 오늘 08:00~14:30 분 기록이 하루치 쌓여 있다(분 기록 이어 받기 이후, 2026-12-29). 저장 자료의 선(391점)과 같은 길이다.
for (let m = 480; m <= 870; m++) minutes.recordTicks('20261208', m, [{ code: '100001', price: 50000 + Math.round(900 * wave(m, 1)), high: 51000, low: 49000, qty: (m - 479) * 1000, amount: (m - 479) * 30, strength: 100 }]);
const userSettings = path.join(root, 'user_settings_autosaved.json');
fs.writeFileSync(userSettings, JSON.stringify({ tabs: [], contents: {} }));
const tracking = createMultiTracking({
    supply: { get store() { return supply.store; }, configure: (...args) => supply.configure(...args) },
    supplyMinute: query => kis.query(query), supplyDays: code => kis.store.dates(code),
    strength, minuteStore, openDate, session, now, settingsFile: () => userSettings, marketsOf: () => ({}), breakout, minutes,
    themeWords: () => ['조선', '반도체', '바이오', '2차전지'], // 테마 버튼으로 등록한 모든 테마(지금 보이는 종목 밖의 것 포함)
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
        await context.addInitScript(() => { window.__msgs = []; window.chrome = { webview: { postMessage: m => window.__msgs.push(String(m)), addEventListener() {} } }; }); // 앱 창(WebView2) 흉내: 창 크기 요청을 모은다
        await page.goto(base + '/multi-chart.html#token=' + launch);
        const tileCodes = () => page.locator('.tile').evaluateAll(list => list.map(el => el.dataset.code));
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 4 && /갱신 중/.test(document.getElementById('main').dataset.state));
        // 1. 화면 구성: 순위 · 추세 조작은 없고, 달력 · 당일 · 더 불러오기 · 수동 종목 입력은 있다
        assert.equal(await page.title(), '멀티 차트');
        assert.deepEqual(await tileCodes(), ['100001', '100002', '100003', '100004']);
        assert.deepEqual(await page.locator('.group h2 span:first-child').allTextContents(), ['반도체', '2차전지']);
        assert.equal(await page.locator('.tile .name').evaluateAll(list => list.length > 0 && list.every(el => el.title === el.textContent + ' (' + el.closest('.tile').dataset.code + ')')), true, '종목명에 마우스를 올리면 이름과 코드가 보인다(title)');
        for (const id of ['chartDateBtn', 'today', 'more', 'addPin']) assert.equal(await page.isVisible('#' + id), true, id + ' 보임');
        for (const selector of ['[data-tab]', '#trend', '#rankView']) assert.equal(await page.locator(selector).first().isVisible(), false, selector + ' 숨김');
        assert.equal(await page.locator('.tile .grip').count(), 0, '끌어서 옮기는 손잡이 없음');
        assert.equal(requests.some(r => r.path === '/multi-tracking/overview'), false, '순위용 overview는 부르지 않는다');
        // 2. 종목 숨김: 서버 상태에서 빠지고 화면에서도 사라진다
        await page.locator('.tile[data-code="100004"] .hide').click();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3);
        assert.deepEqual(calls.at(-1), ['hide', '100004']);
        // 2-1. 종목 카드의 테마 선택(멀티 트래킹과 같다): 고르면 그 테마가 맨 앞으로 가고 카드가 그 묶음으로 옮겨 간다
        const themeSelect = code => page.locator(`.tile[data-code="${code}"] .th select`);
        assert.deepEqual(await themeSelect('100003').locator('option').allTextContents(), ['반도체', '2차전지', '조선', '바이오', '그룹1', '그룹2', '그룹3', '그룹4', '그룹5', '테마 없음', '＋ 새 테마…']);
        // 보이는 종목의 테마(반도체 · 2차전지)가 먼저, 그다음 등록된 나머지 모든 테마(서버가 준 순서)
        assert.equal(await themeSelect('100003').inputValue(), '2차전지');
        await themeSelect('100003').selectOption('반도체');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100003"]')?.closest('.group')?.querySelector('h2 span')?.textContent === '반도체');
        assert.deepEqual(calls.at(-1), ['theme', '100003', '반도체, 2차전지'], '고른 테마를 맨 앞으로, 나머지는 그대로');
        assert.deepEqual(await page.locator('.group h2 span:first-child').allTextContents(), ['반도체'], '카드가 반도체 묶음으로 옮겨 가고 비게 된 2차전지 묶음은 없어진다(100004는 위에서 숨겼다)');
        await themeSelect('100003').selectOption('');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100003"]')?.closest('.group')?.querySelector('h2 span')?.textContent !== '반도체');
        assert.deepEqual(calls.at(-1), ['theme', '100003', ''], '테마 없음은 비운다');
        state.themes = {}; state.rev++; // 뒤 단계가 처음 구성을 가정하므로 되돌린다
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100003"]')?.closest('.group')?.querySelector('h2 span')?.textContent === '2차전지');
        // 3. 수동 종목 입력(2026-12-28): 기본 자동완성 목록(datalist) 대신 입력칸 아래 상자. 글자를 칠 때마다 상자가 뜨고, 배치 · 창 크기 요청은 바뀌지 않는다.
        assert.equal(await page.getAttribute('#addPin', 'list'), null, '기본 자동완성 목록을 쓰지 않는다');
        await page.evaluate(() => { window.__msgs = []; });
        const layoutOf = () => page.evaluate(() => { const box = document.getElementById('addPin').getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height), document.querySelector('header').offsetHeight, innerWidth, innerHeight, document.documentElement.scrollWidth]; });
        await page.click('#addPin');
        const before = await layoutOf();
        for (const ch of '시험종목') { await page.keyboard.type(ch); assert.deepEqual(await layoutOf(), before, ch + ' 친 뒤에도 입력칸 · 머리말 · 창 크기가 그대로'); }
        await page.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 2);
        assert.deepEqual(await page.locator('#addPinMenu .opt').allTextContents(), ['시험종목6100006', '시험종목7100007']);
        const menuBox = await page.locator('#addPinMenu').boundingBox(), inputBox = await page.locator('#addPin').boundingBox();
        assert.ok(menuBox.y >= inputBox.y + inputBox.height - 1 && menuBox.x >= inputBox.x - 1, '상자는 입력칸 바로 아래에 겹쳐 뜬다');
        assert.deepEqual(await page.evaluate(() => window.__msgs), [], '창 크기를 바꾸라는 요청이 없다');
        // 달력은 그림 자체가 버튼이다: 테두리 · 배경이 없고, 날짜 입력칸은 눈에 보이지 않는다
        assert.deepEqual(await page.evaluate(() => { const style = getComputedStyle(document.getElementById('chartDateBtn')), input = document.getElementById('chartDate').getBoundingClientRect(); return [style.borderTopWidth, style.backgroundColor, input.width <= 1]; }), ['0px', 'rgba(0, 0, 0, 0)', true]);
        if (process.env.MT_SHOT) await page.screenshot({ path: path.join(process.env.MT_SHOT, 'multi-chart-add-menu.png'), clip: { x: 0, y: 0, width: 1500, height: 260 } });
        // 한글을 치는 중인 글자(조합 중인 자모)는 검색어에서 뺀다: 상자가 비지 않고 그 글자로 서버를 부르지도 않는다(종목 추가와 같은 동작)
        const searchesBefore = requests.filter(r => r.path === '/multi-tracking/stock-search').length;
        await page.evaluate(() => { const box = document.getElementById('addPin'); box.value = '시험종목ㅁ'; box.dispatchEvent(new Event('input')); });
        await page.waitForTimeout(500);
        assert.equal(requests.filter(r => r.path === '/multi-tracking/stock-search').length, searchesBefore, '조합 중인 글자만 바뀌면 다시 찾지 않는다');
        assert.equal(await page.locator('#addPinMenu .opt').count(), 2, '상자가 그대로');
        assert.equal(requests.some(r => r.path === '/multi-tracking/stock-search' && /[\u3130-\u318f]/.test(r.query?.q || '')), false, '자모가 섞인 검색어는 서버로 가지 않는다');
        // 6을 더 치면 한 종목으로 좁혀진다. ↓ 로 고르고 Enter로 넣는다
        await page.fill('#addPin', '');
        await page.keyboard.type('시험종목6');
        await page.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 1);
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.locator('#addPinMenu .opt[aria-selected="true"]').count(), 1);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100006"]'));
        assert.deepEqual(calls.at(-1), ['manual', '100006']);
        assert.equal(await page.locator('.tile[data-code="100006"] .keep').textContent(), '직접');
        assert.equal(await page.inputValue('#addPin'), '', '넣은 뒤 입력칸은 비운다');
        assert.equal(await page.isHidden('#addPinMenu'), true, '넣은 뒤 상자는 닫힌다');
        // ↓ 로 둘째 항목 고르기 · Esc로 닫기 · 칸을 벗어나기만 하면 넣지 않는다
        await page.fill('#addPin', '시험종목');
        await page.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 2);
        await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
        assert.match(await page.locator('#addPinMenu .opt[aria-selected="true"]').textContent(), /시험종목7/);
        await page.keyboard.press('Escape');
        assert.equal(await page.isHidden('#addPinMenu'), true);
        const manualCalls = calls.filter(call => call[0] === 'manual').length;
        await page.fill('#addPin', '시험종목');
        await page.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 2);
        await page.locator('#chartDate').focus(); // 칸을 벗어난다
        await page.waitForFunction(() => document.getElementById('addPinMenu').hidden);
        assert.equal(calls.filter(call => call[0] === 'manual').length, manualCalls, '칸을 벗어나기만 해서는 종목을 넣지 않는다');
        // 마우스로 고르기
        await page.fill('#addPin', '시험종목7');
        await page.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 1);
        await page.locator('#addPinMenu .opt').click();
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100007"]'));
        assert.deepEqual(calls.at(-1), ['manual', '100007']);
        await page.locator('.tile[data-code="100007"] .hide').click(); // 뒤 단계(날짜별 표 비교)에 영향이 없게 다시 뺀다
        await page.waitForFunction(() => !document.querySelector('.tile[data-code="100007"]'));
        assert.deepEqual(calls.at(-1), ['unmanual', '100007']);
        // 고르지 않고 Enter: 친 코드로 넣는다 · 찾을 수 없는 이름은 안내만 한다
        await page.fill('#addPin', '100007'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100007"]'));
        await page.locator('.tile[data-code="100007"] .hide').click();
        await page.waitForFunction(() => !document.querySelector('.tile[data-code="100007"]'));
        await page.fill('#addPin', '없는종목'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => /찾을 수 없는 종목/.test(document.getElementById('message')?.textContent || document.body.textContent));
        // 열 수 선택지는 멀티 트래킹과 같은 규칙(2026-12-28): 종목이 가장 많은 묶음(반도체 2 · 2차전지 2)의 수까지만 고른다. 1을 골라도 선택지는 그대로다.
        const colOptions = () => page.locator('#cols option').allTextContents();
        assert.deepEqual(await colOptions(), ['1', '2'], '가장 큰 묶음의 종목 수까지');
        await page.selectOption('#cols', '1');
        await page.waitForFunction(() => localStorage.getItem('multi-tracking-cols') === '1');
        await page.waitForTimeout(500);
        assert.deepEqual(await colOptions(), ['1', '2'], '1을 고른 뒤에도 선택지가 그대로다');
        await page.selectOption('#cols', '2');
        await page.waitForFunction(() => localStorage.getItem('multi-tracking-cols') === '2');
        assert.equal(await page.inputValue('#cols'), '2');
        // 4. 달력: 날짜를 고르면 서버 상태가 바뀌고 그날의 종목 · 날짜로 바뀐다
        await page.fill('#chartDate', '2026-12-07');
        await page.waitForFunction(() => /2026-12-07/.test(document.getElementById('main').dataset.state));
        assert.deepEqual(calls.at(-1), ['date', '2026-12-07']);
        assert.deepEqual((await tileCodes()).sort(), ['100005', '100006'], '그날 표의 종목(직접 넣은 100006은 한 번만)');
        assert.equal(await page.$('#chartDateReset'), null, '바깥 오늘 버튼은 없다');
        await page.waitForFunction(() => document.getElementById('chartDateBtn').textContent === '📅12/07');
        // 5. 표 쪽에서 날짜를 바꾸면(서버 상태 변경) 3초 안에 따라온다
        breakout.setDate('');
        await page.waitForFunction(() => document.getElementById('chartDate').value === '' && document.querySelectorAll('.tile').length >= 3, null, { timeout: 8000 });
        await page.waitForFunction(() => document.getElementById('chartDateBtn').textContent === '📅');
        // 달력의 '오늘'(오늘 날짜를 고름): 그 날짜를 서버에 보낸다(서버는 오늘을 '날짜 없음'으로 바꾼다)
        const todayValue = await page.getAttribute('#chartDate', 'max');
        await page.fill('#chartDate', todayValue);
        await page.waitForTimeout(500);
        assert.deepEqual(calls.at(-1), ['date', todayValue]);
        breakout.setDate('');
        await page.waitForFunction(() => document.getElementById('chartDateBtn').textContent === '📅', null, { timeout: 8000 });
        // 5-2. 감지 지점(2026-12-29): 표가 잡은 분(10:00, 3분봉)에 주황 세로 점선이 그려지고, 잡지 않은 종목에는 없다
        const orange = code => page.evaluate(code => {
            const canvas = document.querySelector(`.tile[data-code="${code}"] canvas`), data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, xs = new Set();
            for (let i = 0; i < data.length; i += 4) if (data[i] > 235 && data[i + 1] > 145 && data[i + 1] < 175 && data[i + 2] < 40 && data[i + 3] > 200) xs.add((i / 4) % canvas.width);
            return { xs: [...xs], width: canvas.width / devicePixelRatio, ratio: devicePixelRatio };
        }, code);
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] canvas')?.width > 0);
        const mark = await orange('100001');
        assert.ok(mark.xs.length > 0, '감지 지점 표시가 그려진다');
        const fraction = mark.xs[Math.floor(mark.xs.length / 2)] / mark.ratio / (mark.width - 36);
        assert.ok(fraction > .2 && fraction < .35, '10:00(08:00부터 120분 · 3분봉 가운데) 근처: ' + fraction);
        assert.equal((await orange('100002')).xs.length, 0, '감지하지 않은 종목에는 표시가 없다');
        if (process.env.MT_SHOT) await page.locator('.tile[data-code="100001"]').screenshot({ path: path.join(process.env.MT_SHOT, 'multi-chart-detected.png') });
        // 5-2b. 새로 잡힌 종목 깜박임(2026-12-29): 처음 보이는 목록은 깜박이지 않고, 표에 새로 들어온 종목 카드만 테마 색으로 깜박이다가 누르면 멈춘다
        assert.equal(await page.locator('.tile.alert-new').count(), 0, '서버가 알려 주지 않은 종목은 깜박이지 않는다');
        table[''].push('100007'); state.alerts.add('100007'); state.rev++;
        await page.waitForSelector('.tile[data-code="100007"].alert-new', { timeout: 8000 });
        assert.equal(await page.locator('.tile.alert-new').count(), 1, '새로 들어온 종목 한 곳만 깜박인다');
        assert.equal(await page.locator('.tile[data-code="100007"] .th').evaluate(el => getComputedStyle(el).animationName), 'tileBlink');
        assert.equal(await page.locator('.tile[data-code="100001"] .th').evaluate(el => getComputedStyle(el).animationName), 'none', '기존 종목은 깜박이지 않는다');
        await page.locator('.tile[data-code="100007"] .th').dispatchEvent('pointerdown');
        assert.equal(await page.locator('.tile.alert-new').count(), 0, '카드를 누르면 멈춘다');
        await page.waitForFunction(() => true); await page.waitForTimeout(300);
        assert.deepEqual(calls.filter(call => call[0] === 'ack'), [['ack', '100007']], '눌렀다고 서버에 알려 전고 돌파 표도 같이 멈춘다');
        assert.equal(state.alerts.has('100007'), false);
        state.rev++; await page.waitForTimeout(1500);
        assert.equal(await page.locator('.tile.alert-new').count(), 0, '다시 불러와도 확인한 종목은 깜박이지 않는다');
        // 다른 화면(전고 돌파 표)에서 확인해 서버가 끄면 이 창도 따라 멈춘다
        state.alerts.add('100002'); state.rev++;
        await page.waitForSelector('.tile[data-code="100002"].alert-new', { timeout: 8000 });
        state.alerts.delete('100002'); state.rev++;
        await page.waitForFunction(() => !document.querySelector('.tile.alert-new'), null, { timeout: 8000 });
        // 5-2b. 오늘 잡혔다가 지금은 조건에서 빠진 종목(2026-12-30)은 카드가 흐려지고, 머리줄 어디에 올려도 종목명이 뜬다
        state.dropped.add('100003'); state.rev++;
        await page.waitForSelector('.tile[data-code="100003"].dropped', { timeout: 8000 });
        assert.equal(await page.locator('.tile.dropped').count(), 1, '빠진 종목 한 곳만 흐리다');
        assert.ok(+await page.$eval('.tile[data-code="100003"]', el => getComputedStyle(el).opacity) < 0.7, '흐리게');
        assert.equal(await page.$eval('.tile[data-code="100001"] .th', el => el.title), '시험종목1 (100001)', '머리줄에 종목명 설명');
        assert.equal(await page.$eval('.tile[data-code="100001"] .name', el => el.closest('.th').title.includes('시험종목1')), true);
        state.dropped.delete('100003'); state.rev++;
        await page.waitForFunction(() => !document.querySelector('.tile.dropped'), null, { timeout: 8000 });
        table[''].pop(); state.rev++; await page.waitForFunction(() => !document.querySelector('.tile[data-code="100007"]'), null, { timeout: 8000 });
        // 5-3. 오늘 자료를 일부만 다시 받아도(since) 가격 종류(선 · 캔들)가 바뀌지 않는다(2026-12-29): 바뀌면 화면이 아침부터의 선을 버리고 최근 몇 분의 캔들만 남겼다
        const part = async since => (await tracking.data({ date: '2026-12-08', codes: '100001', since: String(since), chart: '1' })).stocks['100001'];
        const whole = await part(0), recent = await part(840);
        assert.equal(whole.price.type, 'candle', '오늘 가격도 선이 아니라 캔들로 온다(2026-12-29)');
        assert.equal(whole.price.type, recent.price.type, '처음 받은 것과 바뀐 분만 받은 것의 가격 종류가 같다: ' + whole.price.type + ' / ' + recent.price.type);
        assert.ok(whole.price.rows.length > 300 && recent.price.rows.length < 40 && recent.price.rows.every(row => row[0] >= 840), '바뀐 분만 받으면 그 뒤 분만 온다');
        assert.ok(recent.strength.length < 40 && recent.strength.every(row => row[0] >= 840), '체결강도도 마찬가지');
        // 6. 분봉 크기(2026-12-28): 기본 3분, 바꾸면 기억하고 자료는 chart=1로 받는다
        assert.equal(await page.inputValue('#candle'), '3');
        assert.equal(requests.filter(r => r.path === '/multi-tracking/data').every(r => r.query.chart === '1'), true, '멀티 차트는 chart=1로 받는다');
        // 7. 저장 자료가 없는 종목도 전고 돌파 표 조회로 남긴 분 기록(가격 · 대금 · 체결강도 · 프로그램)이 나온다
        breakout.addManual('100008');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100008"]'));
        await page.locator('.tile[data-code="100008"]').scrollIntoViewIfNeeded();
        const hoverInfo = async (fraction, code = '100008') => {
            const box = await page.locator(`.tile[data-code="${code}"] canvas`).boundingBox();
            await page.mouse.move(box.x + (box.width - 36) * fraction, box.y + box.height / 2);
            await page.waitForFunction(selector => /\d{2}-\d{2} \d{2}:\d{2}/.test(document.querySelector(selector)?.textContent || ''), `.tile[data-code="${code}"] .info`);
            return page.locator(`.tile[data-code="${code}"] .info`).textContent();
        };
        // 가로축 450분 중 12:00(= 08:00 + 240분)의 묶음 칸(프로그램 기록이 있는 분)
        const early = await hoverInfo(.5344);
        assert.match(early, /대금/, '거래대금이 보인다: ' + early);
        assert.match(early, /강도/, '체결강도가 보인다: ' + early);
        assert.match(early, /프 /, '프로그램이 보인다: ' + early);
        // 3분봉 → 5분봉: 같은 칸이 다시 그려지고 설정이 남는다. 1분 막대 하나(30백만원)가 묶음 합계(5분 = 150백만원)로 바뀐다.
        const amountOf = text => /대금 ([0-9.]+)(억|천만|백만|천|만|십만)?/.exec(text)?.[0];
        const three = amountOf(early);
        await page.selectOption('#candle', '5');
        await page.waitForFunction(() => localStorage.getItem('multi-tracking-candle') === '5');
        const five = amountOf(await hoverInfo(.5344));
        // 등록 종목은 외국인 · 기관 · 프로그램을 모두 그린다(순서 프 · 외 · 기)
        await page.locator('.tile[data-code="100001"]').scrollIntoViewIfNeeded();
        const registered = await hoverInfo(.5344, '100001');
        assert.match(registered, /프 .*외 .*기 /, '등록 종목은 외국인 · 기관도 보인다: ' + registered);
        assert.match(registered, /대금/, '등록 종목도 거래대금이 보인다: ' + registered);
        assert.notEqual(five, three, '분봉 크기를 바꾸면 거래대금 묶음이 달라진다: ' + three + ' / ' + five);
        // 분봉 크기는 전고 돌파 표의 분봉 목록과 같은 값이다(2026-12-29): 여기서 바꾸면 서버에 알리고, 표 쪽에서 바꾸면 3초 안에 따라온다
        assert.equal(state.candle, '5', '멀티 차트에서 고른 분봉 크기가 서버 상태에 들어간다');
        assert.deepEqual(calls.filter(call => call[0] === 'candle').at(-1), ['candle', '5']);
        breakout.setCandle('2');
        await page.waitForFunction(() => document.getElementById('candle').value === '2' && localStorage.getItem('multi-tracking-candle') === '2', null, { timeout: 8000 });
        const candleCalls = calls.filter(call => call[0] === 'candle').length;
        await page.waitForTimeout(3500);
        assert.equal(calls.filter(call => call[0] === 'candle').length, candleCalls, '표 쪽 값을 따라 바꾼 것을 다시 서버에 보내지 않는다(되돌이 없음)');
        state.amount = true; state.rev++;
        await page.waitForFunction(() => /거래대금 돌파 2분봉/.test(document.getElementById('chartSource').textContent), null, { timeout: 8000 });
        state.amount = false; state.rev++;
        await page.waitForFunction(() => !/거래대금 돌파/.test(document.getElementById('chartSource').textContent), null, { timeout: 8000 });
        // 5. 앱의 기본 창 크기(1250×800, 1400px 이하)에서도 입력칸 폭 · 머리말 · 창 크기가 글자를 칠 때 그대로다(2026-12-28 사용자 증상)
        {
            const narrowToken = (await (await fetch(base + '/api/multi-tracking/window', { method: 'POST', headers: { cookie: 'sid=admin', 'Content-Type': 'application/json' }, body: '{}' })).json()).token;
            const narrowContext = await browser.newContext({ viewport: { width: 1250, height: 800 } });
            await narrowContext.addInitScript(() => { window.__msgs = []; window.chrome = { webview: { postMessage: m => window.__msgs.push(String(m)), addEventListener() {} } }; });
            const narrow = await narrowContext.newPage();
            narrow.on('pageerror', error => errors.push(error.message));
            await narrow.goto(base + '/multi-chart.html#token=' + narrowToken);
            await narrow.waitForFunction(() => document.querySelectorAll('.tile').length >= 3);
            await narrow.waitForTimeout(2500); // 처음 창 폭 맞춤이 끝난 뒤부터 센다
            await narrow.evaluate(() => { window.__msgs = []; });
            const shape = () => narrow.evaluate(() => { const input = document.getElementById('addPin').getBoundingClientRect(); return [Math.round(input.width), Math.round(input.height), document.querySelector('header').offsetHeight, innerWidth, innerHeight, document.documentElement.scrollWidth]; });
            await narrow.click('#addPin');
            const first = await shape();
            assert.ok(first[0] >= 100, '좁은 창에서도 입력칸이 줄지 않는다: ' + first);
            for (const ch of '시험종목') { await narrow.keyboard.type(ch); assert.deepEqual(await shape(), first, ch + ' 친 뒤 크기가 그대로'); }
            await narrow.waitForFunction(() => document.querySelectorAll('#addPinMenu .opt').length === 2);
            const box = await narrow.locator('#addPinMenu').boundingBox();
            assert.ok(box.x >= 0 && box.x + box.width <= 1250 && box.y + box.height <= 800, '상자가 창 안에서 잘리지 않는다: ' + JSON.stringify(box));
            assert.deepEqual(await narrow.evaluate(() => window.__msgs), [], '창 크기를 바꾸라는 요청이 없다');
            await narrowContext.close();
        }
        assert.equal(brokerCalls.length, 0, '증권사를 부르지 않는다: ' + JSON.stringify(brokerCalls));
        assert.deepEqual(errors, []);
    } finally { await browser.close(); server.close(); }
    console.log('ok');
})().catch(error => { console.error(error); process.exit(1); });
