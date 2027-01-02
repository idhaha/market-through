'use strict';
// 멀티 트래킹 창 화면(2026-12-08): 실제 서버 모듈 · 저장소(임시 폴더) · public 화면을 Chrome에서 확인한다. 증권사는 부르지 않는다.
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
const stocks = Array.from({ length: 25 }, (_, i) => ({ code: String(100001 + i), name: '시험종목' + (i + 1), ...(i < 2 ? { market: i ? 'Q' : 'K' } : {}), ...(themes[i] ? { theme: themes[i] } : {}), keep: i === 0 }));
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
stocks.slice(0, 24).forEach((stock, i) => { // 마지막 종목은 자료 없음
    fill('2026-12-04', stock.code, i, 1200); fill('2026-12-07', stock.code, i + 1, 1200); fill('2026-12-08', stock.code, i + 2, 870);
});

// 추세 필터 시험용: 마지막 12분 동안 체결강도 · 프로그램이 100010은 꾸준히 오르고 100011은 꾸준히 내린다(2026-12-09)
// 100012는 9분 내리다 마지막 3분만 반등한다(연속 N분 시험: 3분까지는 잡히고 4분부터는 빠진다)
for (const [code, dir] of [['100010', 1], ['100011', -1], ['100012', 0]]) {
    const live = path.join(root, 'kiwoom-strength-live', '2026-12-08', code + '_AL.jsonl'), flows = [];
    const lines = [];
    for (let k = 0; k < 12; k++) {
        const m = 859 + k; const step = dir ? dir * k : k < 9 ? -k : -8 + 2 * (k - 8); lines.push(JSON.stringify(['p', '20261208' + hm(m) + '00', 100 + step * 1.5, 50000, 90000 + m]));
        flows.push({ t: at('2026-12-08T' + hm(m).replace(/(\d\d)(\d\d)/, '$1:$2') + ':00'), foreign: 0, institution: 0, program: step * 9000 });
    }
    fs.appendFileSync(live, lines.join(String.fromCharCode(10)) + String.fromCharCode(10)); kis.store.mergeMany(code, flows);
    // B 방식의 세로 1칸(평소 1분 변화): 직전 거래일 프로그램이 매분 9,000주씩 움직였다
    kis.store.mergeMany(code, Array.from({ length: 30 }, (_, k) => ({ t: at('2026-12-07T' + hm(600 + k).replace(/(\d\d)(\d\d)/, '$1:$2') + ':00'), foreign: 0, institution: 0, program: 100000 + 9000 * k })));
}

// 장 초반에 체결강도가 600%까지 튄 종목
fs.appendFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-08', '100004_AL.jsonl'), Array.from({ length: 20 }, (_, i) => JSON.stringify(['p', '20261208' + hm(480 + i) + '00', 600, 50000, i])).join(String.fromCharCode(10)) + String.fromCharCode(10));

const userSettings = path.join(root, 'user_settings_autosaved.json');
fs.writeFileSync(userSettings, JSON.stringify({ tabs: [], contents: {} }));
const session = req => /sid=admin/.test(req.headers.cookie || '') ? { email: 'admin@x' } : /sid=user/.test(req.headers.cookie || '') ? { email: 'user@x' } : null;
const tracking = createMultiTracking({
    supply: { get store() { return supply.store; }, configure: (...args) => supply.configure(...args) },
    supplyMinute: query => kis.query(query), supplyDays: code => kis.store.dates(code),
    strength, minuteStore, openDate, session, now, settingsFile: () => userSettings, marketsOf: codes => codes.includes('999999') ? { 999999: 'Q' } : {},
    themeWords: () => ['등록만된테마', '바이오'], // 테마 버튼으로 등록했지만 지금 보이는 종목에는 없는 테마
    daily: { saved: symbol => symbol === '100001_AL' ? { through: '20261207', rows: Array.from({ length: 120 }, (_, i) => {
        const day = new Date(Date.parse('2026-12-07T00:00:00Z') - (119 - i) * 86400000).toISOString().slice(0, 10).replaceAll('-', ''); return { dt: day, open_pric: '50000', cur_prc: String(49700 + i % 5 * 150) }; }) } : null }
});
tracking.setRank('turnover', [{ stk_cd: '100003', stk_nm: '시험종목3' }, { stk_cd: '999999', stk_nm: '미등록종목' }, { stk_cd: '100001', stk_nm: '시험종목1' }]);
tracking.setRank('views', [{ stk_cd: '100001', stk_nm: '시험종목1' }, { stk_cd: '100007', stk_nm: '시험종목7' }]);

(async () => {
    const app = express(); app.use(express.json());
    const requests = [];
    app.use('/api', (req, res, next) => {
        requests.push({ path: req.path, query: req.query });
        if (req.path === '/auth/session') return res.json({ user: session(req) });
        if (tracking.handles(req)) return tracking.authorize(req, res, next);
        const user = session(req); if (!user) return res.status(401).json({ error: '로그인 필요' });
        req.authUser = user; next();
    });
    tracking.mount(app);
    app.get('/launch-test', (req, res) => res.send('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/quick-note.css"><div id="rankIndependentControls"><button data-independent="rank">순위 독립창</button></div><script src="/multi-tracking-launch.js"></script>'));
    app.use(express.static(publicDir));
    const server = app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    const errors = [];
    const shot = async (page, name) => { if (process.env.MT_SHOT) await page.screenshot({ path: path.join(process.env.MT_SHOT, name + '.png') }); };
    try {
        // ---- 쿠키 없는 앱 창: 주소의 여는 토큰으로 연결
        const launch = (await (await fetch(base + '/api/multi-tracking/window', { method: 'POST', headers: { cookie: 'sid=admin', 'Content-Type': 'application/json' }, body: '{}' })).json()).token;
        const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
        // 화면 시계도 시험 날(12/8 장중)로: 이평선의 '오늘 시가'가 화면 날짜를 본다
        await context.addInitScript(start => { const real = Date.now.bind(Date), offset = start - real(); Date.now = () => real() + offset; }, clock.t);
        await context.addInitScript(() => { const draw = CanvasRenderingContext2D.prototype.fillText; window.__texts = []; CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) { if (window.__texts.length < 20000) window.__texts.push([String(text), x, this.canvas.clientWidth]); return draw.call(this, text, x, y, ...rest); }; });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error' && !/favicon|409|Failed to load resource/.test(message.text())) errors.push(message.text()); });
        await page.goto(base + '/multi-tracking.html#token=' + launch);
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 25 && /갱신 중/.test(document.getElementById('main').dataset.state));
        assert.equal(new URL(page.url()).hash, '', '주소의 토큰은 지운다');
        assert.equal(await page.isVisible('#message'), false, await page.textContent('#message'));
        assert.deepEqual(await page.locator('.group h2 span:first-child').allTextContents(), ['반도체', '2차전지', '조선', '테마 없음']);
        assert.equal(await page.locator('.tile .name').evaluateAll(list => list.length > 0 && list.every(el => el.title === el.textContent + ' (' + el.closest('.tile').dataset.code + ')')), true, '종목명에 마우스를 올리면 이름과 코드가 보인다(title)');
        const colors = await page.locator('.group').evaluateAll(list => list.map(el => getComputedStyle(el).borderTopColor));
        assert.equal(new Set(colors).size, 4, '테마마다 다른 테두리 색');
        assert.equal(await page.locator('.group').first().evaluate(el => getComputedStyle(el).borderTopWidth), '5px', '테마 테두리 두께');
        // 예전에 저장된 색이 겹쳐 있어도(2차전지와 신재생처럼) 한 화면에 같이 보이는 테마는 서로 다른 색으로 옮겨 준다(2026-12-29)
        await page.evaluate(() => { const key = Object.keys(localStorage).find(name => name.endsWith('theme-colors')); localStorage.setItem(key, JSON.stringify({ '반도체': 1, '2차전지': 1, '조선': 1 })); });
        await page.fill('#filter', '시험'); await page.fill('#filter', ''); await page.waitForTimeout(200);
        const sameColors = await page.locator('.group').evaluateAll(list => list.map(el => getComputedStyle(el).borderTopColor));
        assert.equal(new Set(sameColors).size, sameColors.length, '겹쳐 저장된 테마 색도 서로 다르게 옮긴다: ' + sameColors.join(' '));
        const reloadAll = () => page.evaluate(() => window.refreshNativeMultiTrackingCredentials('x')); // 앱에서 버튼을 다시 누른 것과 같은 전체 다시 읽기
        const dataCalls = () => requests.filter(r => r.path === '/multi-tracking/data');
        assert.deepEqual(dataCalls().map(r => r.query.codes.split(',').length), [20, 5], '20종목씩');

        // 칸 높이 3등분 · 그려진 색(가격 · 체결강도 빨강/파랑 · 수급) · 점선 기준선 색
        const paintOf = code => page.evaluate(code => {
            const canvas = document.querySelector(`.tile[data-code="${code}"] canvas`), c = canvas.getContext('2d'), ratio = devicePixelRatio;
            const third = (canvas.clientHeight - 12) / 3;
            const count = (index, rgb) => {
                const data = c.getImageData(0, Math.ceil((third * index + 2) * ratio), Math.floor((canvas.clientWidth - 36) * ratio), Math.floor((third - 4) * ratio)).data;
                let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 150 && Math.abs(data[i] - rgb[0]) + Math.abs(data[i + 1] - rgb[1]) + Math.abs(data[i + 2] - rgb[2]) < 40) n++;
                return n;
            };
            const dark = [51, 65, 85], red = [220, 38, 38], blue = [37, 99, 235], base = [100, 116, 139];
            return { priceLine: count(0, dark), priceRed: count(0, red), strengthRed: count(1, red), strengthBlue: count(1, blue), strengthBase: count(1, base),
                foreign: count(2, [225, 29, 72]), institution: count(2, [22, 163, 74]), program: count(2, [139, 92, 246]), supplyBase: count(2, base) };
        }, code);
        let painted = await paintOf('100001');
        assert.ok(painted.priceLine > 100 && painted.priceRed < 10, '오늘 가격은 선 ' + JSON.stringify(painted));
        for (const key of ['strengthRed', 'strengthBlue', 'strengthBase', 'foreign', 'institution', 'program', 'supplyBase']) assert.ok(painted[key] > 20, key + ' ' + JSON.stringify(painted));
        assert.equal(await page.locator('.tile[data-code="100025"] .info').textContent(), '저장 자료 없음');
        await shot(page, '1-reg-today');

        // 이평선: 다른 카드와 같은 색(5일 자홍). 저장된 일봉이 있는 종목에만 그린다(2026-12-09)
        const magenta = code => page.evaluate(code => {
            const canvas = document.querySelector(`.tile[data-code="${code}"] canvas`), ratio = devicePixelRatio, third = (canvas.clientHeight - 12) / 3;
            const data = canvas.getContext('2d').getImageData(0, 0, Math.floor((canvas.clientWidth - 36) * ratio), Math.floor(third * ratio)).data;
            let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200 && data[i + 3] > 100) n++; return n;
        }, code);
        await page.waitForFunction(() => performance.getEntriesByType('resource').some(e => e.name.includes('multi-tracking/day-ma')));
        await page.waitForTimeout(500);
        assert.ok(await magenta('100001') > 20, '이평선 ' + await magenta('100001'));
        assert.equal(await magenta('100002'), 0, '일봉이 없는 종목에는 없다');
        await shot(page, '9-ma');

        // 체결강도 세로축은 모든 종목이 같다(2026-12-08): 튄 종목이 있어도 50~150%, 범위를 넘는 부분은 그리지 않는다
        const axisLabels = () => page.evaluate(() => {
            const seen = new Map(), original = CanvasRenderingContext2D.prototype.fillText;
            CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) { if (/^-?\d+%$/.test(String(text))) seen.set(this.canvas, [...(seen.get(this.canvas) || []), text]); return original.call(this, text, ...rest); };
            window.dispatchEvent(new Event('resize'));
            CanvasRenderingContext2D.prototype.fillText = original;
            return [...new Set([...seen.values()].map(list => list.join()))];
        });
        assert.deepEqual(await axisLabels(), ['100%,150%,50%'], '모든 칸이 같은 눈금');
        const edge = await page.evaluate(() => {
            const canvas = document.querySelector('.tile[data-code="100004"] canvas'), ratio = devicePixelRatio, third = (canvas.clientHeight - 12) / 3;
            const data = canvas.getContext('2d').getImageData(0, Math.floor((third + 3) * ratio), Math.floor(7 * ratio), Math.ceil(8 * ratio)).data;
            let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90 && data[i + 3] > 150) n++;
            return n;
        });
        assert.equal(edge, 0, '범위를 넘은 구간(600%)은 끝선에도 선을 긋지 않는다');
        await page.selectOption('#range', '100');
        assert.deepEqual(await axisLabels(), ['100%,200%,0%']);
        // 자동: 예전처럼 종목마다 자료에 맞춰 연다(100%는 가운데)
        await page.selectOption('#range', 'auto', { timeout: 3000 });
        const auto = await axisLabels();
        assert.ok(auto.length >= 2 && auto.includes('100%,600%,-400%') && auto.includes('100%,140%,60%'), JSON.stringify(auto));
        await page.selectOption('#range', '50');
        // 높이 선택: 모든 칸이 함께 바뀌고 차트를 다시 그린다
        const plotHeights = () => page.locator('.plot').evaluateAll(list => [...new Set(list.map(el => el.clientHeight))]);
        assert.deepEqual(await plotHeights(), [312]);
        await page.selectOption('#height', '420');
        assert.deepEqual(await plotHeights(), [420]);
        assert.equal(await page.locator('.tile[data-code="100001"] canvas').evaluate(el => el.height === Math.round(el.clientHeight * devicePixelRatio)), true, '새 높이로 다시 그림');
        await page.selectOption('#height', '312');

        // 마우스 세로선은 화면의 모든 칸에 같은 시각
        const box = await page.locator('.tile[data-code="100001"] .plot').boundingBox();
        await page.mouse.move(box.x + (box.width - 36) * ((600 - 480) / WIDTH), box.y + 20);
        const infos = await page.locator('.tile[data-code="100001"] .info, .tile[data-code="100002"] .info').allTextContents();
        for (const text of infos) assert.match(text, /^12-08 10:00 · [\d,]+ · 강도 [\d.]+ · 프 [^·]+ 외 [^·]+ 기 /, text);
        assert.deepEqual((await page.locator('.legend').textContent()).match(/프로그램|외국인|기관/g), ['프로그램', '외국인', '기관']);
        // 숫자 글자색: 체결강도 100 이상 빨강 · 미만 파랑, 외국인 · 기관 · 프로그램은 종목 수급 카드 색
        const inks = () => page.locator('.tile[data-code="100001"] .info span').evaluateAll(list => list.map(el => [el.textContent.split(' ')[0], el.textContent.split(' ')[1], getComputedStyle(el).color]));
        const seenColors = new Set();
        for (let minute = 580; minute <= 860; minute += 20) {
            await page.mouse.move(box.x + (box.width - 36) * ((minute - 480) / WIDTH), box.y + 20);
            const [strong, ...flows] = await inks();
            assert.equal(strong[2], Number(strong[1]) >= 100 ? 'rgb(220, 38, 38)' : 'rgb(37, 99, 235)', strong.join(' '));
            seenColors.add(strong[2]);
            assert.deepEqual(flows.map(f => [f[0], f[2]]), [['프', 'rgb(139, 92, 246)'], ['외', 'rgb(225, 29, 72)'], ['기', 'rgb(22, 163, 74)']]);
        }
        assert.equal(seenColors.size, 2, '100 위 · 아래를 모두 확인');
        await page.mouse.move(box.x + (box.width - 36) * ((600 - 480) / WIDTH), box.y + 20);
        const crosses = await page.locator('.cross').evaluateAll(list => list.filter(el => el.style.display === 'block').map(el => el.style.left));
        assert.ok(crosses.length >= 8 && new Set(crosses).size === 1, '보이는 칸 모두 같은 위치 ' + crosses.length);
        await shot(page, '2-crosshair');
        await page.mouse.move(5, 5);

        // 끌어서 확대(2026-12-08): 한 칸에서 오른쪽으로 끌면 모든 칸이 같은 구간, 왼쪽으로 끌면 전체
        const plotOf = async code => page.locator(`.tile[data-code="${code}"] .plot`).boundingBox();
        const xAt = (box, minute) => box.x + (box.width - 36) * ((minute - 480) / WIDTH);
        const drag = async (code, fromX, toX) => { const b = await plotOf(code); await page.mouse.move(fromX, b.y + 40); await page.mouse.down(); await page.mouse.move((fromX + toX) / 2, b.y + 40); await page.mouse.move(toX, b.y + 40); };
        const middle = async code => { const b = await plotOf(code); await page.mouse.move(b.x + (b.width - 36) / 2, b.y + 40); return page.locator(`.tile[data-code="${code}"] .info`).textContent(); };
        let b1 = await plotOf('100001');
        await drag('100001', xAt(b1, 600), xAt(b1, 660));
        const marked = await page.locator('.selection').evaluateAll(list => list.filter(el => el.style.display === 'block').length);
        assert.ok(marked >= 8, '끄는 구간은 모든 칸에 표시 ' + marked);
        await page.mouse.up();
        assert.match(await page.getAttribute('#main', 'data-state'), /확대 (09:59|10:00)~(11:00|11:01)/);
        for (const code of ['100001', '100002']) assert.match(await middle(code), /^12-08 10:(29|30|31) · /, code + ' 확대 구간의 가운데');
        const axisInk = await page.locator('.tile[data-code="100001"] canvas').evaluate(canvas => {
            const ratio = devicePixelRatio, data = canvas.getContext('2d').getImageData(Math.ceil((canvas.clientWidth - 36) * ratio), 0, Math.floor(3 * ratio), Math.floor((canvas.clientHeight - 12) / 3 * ratio)).data;
            let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i] > 100) n++; return n;
        });
        assert.equal(axisInk, 0, '확대한 가격선이 오른쪽 축 자리로 넘치지 않는다');
        await shot(page, '5-zoom');
        // 확대한 상태에서 다시 확대, 1분 갱신에도 유지
        b1 = await plotOf('100002');
        await drag('100002', b1.x + (b1.width - 36) * .25, b1.x + (b1.width - 36) * .5); await page.mouse.up();
        assert.match(await middle('100001'), /^12-08 10:(2[1-4]) · /);
        await page.evaluate(() => window.refreshNativeMultiTrackingCredentials('x'));
        await page.waitForTimeout(800);
        assert.match(await page.getAttribute('#main', 'data-state'), /확대/);
        // 왼쪽으로 끌면 전체
        b1 = await plotOf('100001');
        await drag('100001', xAt(b1, 900), xAt(b1, 700)); await page.mouse.up();
        assert.doesNotMatch(await page.getAttribute('#main', 'data-state'), /확대/);
        assert.match(await middle('100001'), /^12-08 11:45 · /); // 08:00~15:30(450분)의 가운데
        // 살짝 움직인 클릭은 무시, 두 번 누르면 전체(전체 보기 단추는 없다)
        assert.equal(await page.locator('#unzoom').count(), 0);
        await drag('100001', xAt(b1, 700), xAt(b1, 700) + 4); await page.mouse.up();
        assert.doesNotMatch(await page.getAttribute('#main', 'data-state'), /확대/);
        await drag('100001', xAt(b1, 600), xAt(b1, 800)); await page.mouse.up();
        assert.match(await page.getAttribute('#main', 'data-state'), /확대/);
        await page.mouse.dblclick(xAt(b1, 700), b1.y + 40);
        assert.doesNotMatch(await page.getAttribute('#main', 'data-state'), /확대/);
        await drag('100001', xAt(b1, 600), xAt(b1, 800)); await page.mouse.up();
        await page.mouse.move(5, 5);

        // ---- 체결강도 범위: 가장 최근 값으로 종목을 거른다(2026-12-09)
        assert.deepEqual(await page.locator('#strong option').allTextContents(), ['전체', ...[100, 90, 80, 70, 60, 50].map(n => `+${n} 이상`), ...[100, 90, 80, 70, 60, 50].map(n => `+${n} 이하`)]);
        const shownCodes = () => page.locator('.tile').evaluateAll(list => list.map(el => el.dataset.code).sort());
        const lastValue = code => strength.stored(code, '2026-12-08').at(-1)?.value;
        const expected = test => stocks.map(s => s.code).filter(code => lastValue(code) != null && test(lastValue(code))).sort();
        for (const [value, test] of [['ge100', v => v >= 100], ['ge90', v => v >= 90], ['le100', v => v <= 100], ['le80', v => v <= 80]]) {
            await page.selectOption('#strong', value);
            assert.ok(expected(test).length > 0 && expected(test).length < 24, value + ' 시험 자료');
            assert.deepEqual(await shownCodes(), expected(test), value);
        }
        assert.match(await page.textContent('#hint'), /이동할 수 없습니다/);
        await page.selectOption('#strong', 'le50');
        assert.equal(await page.locator('.empty').textContent(), '체결강도 조건에 맞는 종목이 없습니다.');
        // 값이 바뀌면 다음 갱신 때 목록도 바뀐다
        const low = path.join(root, 'kiwoom-strength-live', '2026-12-08', '100002_AL.jsonl'), original = fs.readFileSync(low, 'utf8');
        fs.appendFileSync(low, JSON.stringify(['p', '20261208143000', 45, 50000, 9]) + '\n');
        await reloadAll();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 1 && document.querySelector('.tile').dataset.code === '100002', null, { timeout: 5000 });
        fs.writeFileSync(low, original);
        await reloadAll();
        await page.waitForFunction(() => !document.querySelector('.tile'), null, { timeout: 5000 });
        await page.selectOption('#strong', '');
        assert.equal(await page.locator('.tile').count(), 25, '전체로 돌아온다');

        // ---- 첫째 줄: 제목 · 탭 · 순위 보기 · 범례 · 항상 위, 둘째 줄: 열 ~ 테마 찾기(2026-12-10 두 줄 위치를 맞바꿈). 탭을 바꿔도 같은 자리
        const FIXED = ['[data-tab="rank"]', '[data-tab="reg"]', '#today', '#more', '#cols', '#height', '#range', '#strong', '#filter', '#unit', '#topmost'];
        const places = async () => Promise.all(FIXED.map(async s => { const r = await page.locator(s).boundingBox(); return [s, Math.round(r.x), Math.round(r.y)]; }));
        const regPlaces = await places();
        assert.equal(await page.locator('#refresh, #stamp').count(), 0, '새로고침 단추와 안내 글은 없다');
        await page.click('[data-tab="rank"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 5);
        assert.deepEqual(await places(), regPlaces, '순위 탭에서도 같은 자리');
        const rankGroup = await page.evaluate(() => { const group = document.querySelector('.group[data-rank]'), main = document.getElementById('main'); return [group.getBoundingClientRect().width, main.clientWidth, Number(group.dataset.count)]; });
        assert.ok(rankGroup[0] >= rankGroup[1] - 20, '순위 묶음은 늘 전체 폭: ' + rankGroup);
        const placeOf = async selector => page.locator(selector).boundingBox();
        const legendBox = await placeOf('.legend'), rankViewBox = await placeOf('#rankView'), moreBox = await placeOf('#more'), colsBox = await placeOf('#cols'), topBox = await placeOf('#topmost');
        assert.ok(rankViewBox.x >= moreBox.x + moreBox.width && rankViewBox.x + rankViewBox.width <= legendBox.x + 1, '순위 보기는 범례 앞(가운데)');
        assert.ok(topBox.x >= legendBox.x + legendBox.width - 1 && topBox.x + topBox.width > 1400, '항상 위가 첫째 줄 맨 오른쪽');
        assert.ok(colsBox.y > topBox.y + 10 && (await placeOf('#filter')).y > topBox.y + 10, '열 ~ 테마 찾기는 둘째 줄');
        assert.ok((await placeOf('#filter')).x < colsBox.x, '종목 찾기는 둘째 줄 맨 왼쪽');
        const unitBox = await placeOf('#unit'), filterBox = await placeOf('#filter');
        assert.ok(unitBox.x > filterBox.x + filterBox.width && unitBox.x + unitBox.width < colsBox.x, '수급 단위는 종목 찾기 바로 오른쪽(열 선택 앞)');
        assert.ok((await page.locator('.legend').textContent()).includes('지난날 캔들'), '범례는 첫째 줄');
        // 안내 i(2026-12-13): 제목 바로 오른쪽에 있고, 누르면 받는 자료 · 규칙 표가 열린다. 증권사 TR 이름이 들어 있다
        const infoBox = await placeOf('.mt-info-button'), titleBox = await placeOf('header h1');
        assert.ok(infoBox.x >= titleBox.x + titleBox.width - 1 && Math.abs(infoBox.y - titleBox.y) < 20, '안내 i는 제목 바로 오른쪽');
        await page.click('.mt-info-button');
        const guideView = await page.evaluate(() => { const d = document.getElementById('multiTrackingGuide'); return { open: d.open, titles: [...d.querySelectorAll('.data-collection-category > h3')].map(h => h.textContent), text: d.textContent }; });
        assert.equal(guideView.open, true, 'i를 누르면 안내가 열린다');
        assert.deepEqual(guideView.titles, ['받는 자료', '화면 보는 법', '추세 필터와 점의 규칙', '알려진 한계 (2026-12-13)']);
        ['ka10095', 'H0UNPGM0', 'kiwoom-strength-live', 'kis-supply', '달력 · 더 불러오기', 'y번째 봉'].forEach(word => assert.ok(guideView.text.includes(word), '안내에 ' + word));
        assert.equal(await page.locator('#multiTrackingGuide .mt-guide-close').count(), 2, '닫기가 맨 위와 맨 아래에 있다');
        assert.equal(await page.locator('#multiTrackingGuide > :last-child .mt-guide-close').count(), 1, '마지막 요소가 닫기 단추');
        await page.locator('#multiTrackingGuide .mt-guide-close').last().click(); // 맨 아래 닫기로 닫는다
        assert.equal(await page.locator('#multiTrackingGuide').evaluate(d => d.open), false, '맨 아래 닫기로 닫힌다');
        await page.click('.mt-info-button'); await page.locator('.mt-guide-close').first().click();
        assert.equal(await page.evaluate(() => document.getElementById('multiTrackingGuide').open), false, '닫기');
        // 가장 많이 나온 상태(순위 탭)에서도 한 줄. 175% 배율 PC 전체 화면(1646)과 기본 창(1250)
        for (const width of [1646, 1500, 1250]) {
            await page.setViewportSize({ width, height: 900 });
            const lines = await page.evaluate(() => [...document.querySelectorAll('header .row')].map(row => ({ over: row.scrollWidth - row.clientWidth,
                middles: [...row.children].filter(el => el.offsetWidth && !/gap|sp/.test(el.className)).map(el => Math.round(el.offsetTop + el.offsetHeight / 2)) })));
            lines.forEach((line, k) => {
                assert.ok(line.over <= 0, width + 'px ' + (k + 1) + '째 줄 넘침 ' + line.over);
                assert.ok(Math.max(...line.middles) - Math.min(...line.middles) <= 4, width + 'px ' + (k + 1) + '째 줄 한 줄 ' + line.middles);
            });
            await shot(page, '7-header-' + width);
        }
        await page.setViewportSize({ width: 1500, height: 900 });
        await shot(page, '6-header-rank');
        await page.click('[data-tab="reg"]');
        await page.waitForTimeout(1000);

        // ---- 열 선택지와 테마 줄바꿈(2026-12-09): 열이 남아도 다른 테마는 다음 줄에서 시작한다
        assert.deepEqual(await page.locator('#cols option').allTextContents(), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '12']);
        const groupBoxes = () => page.locator('.group').evaluateAll(list => list.map(el => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.bottom), Math.round(r.width)]; }));
        const columnsIn = () => page.locator('.group').first().locator('.tile').evaluateAll(list => list.filter(el => el.offsetTop === list[0].offsetTop).length);
        for (const cols of ['1', '4', '12']) {
            await page.selectOption('#cols', cols);
            const groups = await groupBoxes();
            assert.ok(groups.length >= 4);
            groups.slice(1).forEach((g, i) => assert.ok(g[1] >= groups[i][2] && g[0] === groups[0][0], cols + '열: 테마마다 새 줄 ' + JSON.stringify(groups)));
            assert.equal(await columnsIn(), Math.min(Number(cols), await page.locator('.group').first().locator('.tile').count()), cols + '열');
            const cut = await page.locator('.tile .name').evaluateAll(list => list.filter(el => el.clientWidth < el.scrollWidth || !el.clientWidth).length);
            assert.equal(cut, 0, cols + '열에서도 종목 이름이 다 보인다');
            await shot(page, '8-cols-' + cols);
        }
        await page.selectOption('#cols', '4');

        // ---- 열 수는 종목이 가장 많은 테마 묶음까지만(2026-12-09). 고른 값은 기억해 두고 묶음이 커지면 되돌린다
        const colOptions = () => page.locator('#cols option').allTextContents();
        const themesBefore = Object.fromEntries(supply.store.config().stocks.map(s => [s.code, s.theme || '']));
        const codesNow = () => supply.store.config().stocks.map(s => s.code);
        await page.selectOption('#cols', '12');
        await supply.configure(codesNow(), supply.store.config().revision, undefined, Object.fromEntries(codesNow().map((code, i) => [code, '묶음' + Math.floor(i / 5)])));
        await reloadAll();
        await page.waitForFunction(() => document.querySelectorAll('#cols option').length === 5, null, { timeout: 5000 });
        assert.deepEqual([await colOptions(), await page.inputValue('#cols'), await columnsIn()], [['1', '2', '3', '4', '5'], '5', 5]);
        await page.click('[data-tab="rank"]');
        await page.waitForFunction(() => document.querySelectorAll('#cols option').length === 11);
        assert.equal(await page.inputValue('#cols'), '12', '순위 탭은 테마가 없어 제한하지 않는다');
        await page.click('[data-tab="reg"]');
        await page.waitForFunction(() => document.querySelectorAll('#cols option').length === 5);
        await supply.configure(codesNow(), supply.store.config().revision, undefined, themesBefore);
        await reloadAll();
        await page.waitForFunction(() => document.getElementById('cols').value === '12', null, { timeout: 5000 });
        assert.equal((await colOptions()).length, 11);
        await page.selectOption('#cols', '4');

        // 찾기 · 거르기로 일부만 보여도 열 수 선택지 · 고른 값 · 카드 크기는 그대로다(2026-12-10 사용자 결정: 창 폭과 고른 열 수 말고는 카드 크기를 바꾸지 않는다)
        await page.selectOption('#cols', '12');
        const tileWidth = code => page.locator(`.tile[data-code="${code}"]`).evaluate(el => Math.round(el.getBoundingClientRect().width));
        const widthBefore = await tileWidth('100009');
        await page.fill('#filter', '조선');
        assert.deepEqual([(await colOptions()).length, await page.inputValue('#cols'), await columnsIn()], [11, '12', 2]);
        assert.ok(Math.abs(await tileWidth('100009') - widthBefore) <= 2, '거르는 중에도 카드 크기가 같다: ' + widthBefore + ' → ' + await tileWidth('100009'));
        await page.fill('#filter', '');
        assert.ok(Math.abs(await tileWidth('100009') - widthBefore) <= 2, '거름을 풀어도 카드 크기가 같다');
        assert.deepEqual([(await colOptions()).length, await page.inputValue('#cols')], [11, '12']);
        await page.selectOption('#cols', '4');

        // 더 불러오기: 하루씩 앞에 붙고 지난날은 캔들, 더 없으면 비활성 · 당일로 복귀
        await page.click('#more');
        await page.waitForFunction(() => /2026-12-07 ~ 2026-12-08/.test(document.getElementById('main').dataset.state));
        await page.waitForTimeout(500);
        painted = await paintOf('100001');
        assert.ok(painted.priceRed > 20 && painted.priceLine > 50, '지난날 캔들 + 오늘 선 ' + JSON.stringify(painted));
        assert.ok(await page.evaluate(() => {
            const canvas = document.querySelector('.tile[data-code="100001"] canvas'), ratio = devicePixelRatio, third = (canvas.clientHeight - 12) / 3;
            const data = canvas.getContext('2d').getImageData(0, 0, Math.floor((canvas.clientWidth - 36) / 2 * ratio), Math.floor(third * ratio)).data;
            let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200 && data[i + 3] > 100) n++; return n > 10;
        }), '지난날 구간에도 이평선');
        await page.click('#more');
        await page.waitForFunction(() => /2026-12-04 ~ 2026-12-08/.test(document.getElementById('main').dataset.state) && document.getElementById('more').disabled);
        await page.waitForTimeout(500);
        await shot(page, '3-three-days');
        await page.click('#today');
        assert.doesNotMatch(await page.getAttribute('#main', 'data-state'), /확대/, '당일은 전체로');
        await page.waitForFunction(() => /당일 2026-12-08/.test(document.getElementById('main').dataset.state));

        // 1분 갱신(바뀐 분만): 파일에 줄이 늘면 값이 바뀐다
        fs.appendFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-08', '100001_AL.jsonl'), JSON.stringify(['p', '20261208143100', 120, 61234, 9]) + '\n');
        clock.t = at('2026-12-08T14:31:20');
        const before = dataCalls().length;
        await page.evaluate(() => window.refreshNativeMultiTrackingCredentials('x')); // 이미 연결된 창은 잘못된 새 토큰에도 계속 쓴다
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] .info').textContent === '현재가 61,234');
        assert.equal(await page.isVisible('#message'), false);
        assert.ok(dataCalls().length > before);

        // 다른 탭을 보는 사이에 쌓인 값은 탭으로 돌아오면 빠짐없이 보인다(2026-12-08: 마지막 받은 분을 종목마다 기억)
        fs.appendFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-08', '100002_AL.jsonl'), JSON.stringify(['p', '20261208143500', 120, 62345, 9]) + '\n');
        clock.t = at('2026-12-08T15:00:20');
        await page.click('[data-tab="rank"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 5);
        await page.waitForTimeout(800);
        await page.click('[data-tab="reg"]');
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100002"] .info')?.textContent === '현재가 62,345', null, { timeout: 5000 });

        // 테마 선택으로 이동 · 새 테마
        await page.selectOption('.tile[data-code="100002"] select', '조선');
        await page.waitForFunction(() => [...document.querySelectorAll('.group')].some(el => el.querySelector('h2 span').textContent === '조선' && !!el.querySelector('.tile[data-code="100002"]')));
        assert.equal(supply.store.config().stocks.find(s => s.code === '100002').theme, '조선, 반도체', '고른 단어는 맨 앞으로, 나머지는 그대로');
        page.once('dialog', dialog => dialog.accept('로봇'));
        await page.selectOption('.tile[data-code="100003"] select', '__new');
        await page.waitForFunction(() => [...document.querySelectorAll('.group h2 span:first-child')].some(el => el.textContent === '로봇'));
        assert.equal(supply.store.config().stocks.length, 25);
        assert.equal(supply.store.config().stocks.find(s => s.code === '100001').keep, true);

        // 끌어서 이동: 다른 테마의 칸 앞에 놓으면 그 테마 · 그 자리
        const order = () => supply.store.config().stocks.map(s => s.code);
        await page.locator('.tile[data-code="100005"] .grip').dragTo(page.locator('.tile[data-code="100006"] .th .name'));
        await page.waitForFunction(() => /2차전지/.test(document.getElementById('toast').textContent));
        assert.equal(supply.store.config().stocks.find(s => s.code === '100005').theme, '2차전지');
        assert.equal(order().indexOf('100005') + 1, order().indexOf('100006'));
        // 같은 테마 안에서 순서만
        await page.locator('.tile[data-code="100004"] .grip').dragTo(page.locator('.tile[data-code="100001"] .th .name'));
        await page.waitForFunction(() => /순서를 옮겼습니다/.test(document.getElementById('toast').textContent));
        assert.equal(order()[0], '100004');

        // 다른 창에서 먼저 바꾼 경우: 알리고 최신 목록을 다시 읽는다
        await supply.configure(order(), supply.store.config().revision, undefined, { '100009': '해운' });
        await page.selectOption('.tile[data-code="100010"] select', '');
        await page.waitForFunction(() => [...document.querySelectorAll('.group h2 span:first-child')].some(el => el.textContent === '해운'));
        assert.equal(supply.store.config().stocks.find(s => s.code === '100010').theme, '조선', '충돌한 변경은 저장하지 않음');

        // ---- 쉼표로 여러 단어인 테마명은 맨 앞 단어의 묶음 하나에(2026-12-12, 예전엔 가장 큰 단어 묶음)
        const themeOf = code => supply.store.config().stocks.find(s => s.code === code).theme || '';
        const backup = Object.fromEntries(['100011', '100012', '100013', '100014', '100015', '100016'].map(code => [code, themeOf(code)]));
        await supply.configure(order(), supply.store.config().revision, undefined,
            { '100011': '반도체, 엔비디아', '100012': '원전, 수소차', '100013': '전력, 수소차', '100014': '수소차', '100015': '원전', '100016': '원전' });
        await reloadAll();
        await page.waitForFunction(() => [...document.querySelectorAll('.group h2 span:first-child')].some(el => el.textContent === '수소차'));
        const groupName = code => page.evaluate(code => document.querySelector(`.tile[data-code="${code}"]`).closest('.group').querySelector('h2 span').textContent, code);
        for (const [code, expected] of [['100011', '반도체'], ['100012', '원전'], ['100013', '전력'], ['100014', '수소차'], ['100015', '원전']])
            assert.equal(await groupName(code), expected, code + ' 맨 앞 단어의 묶음');
        await reloadAll();
        await page.waitForTimeout(800);
        const titles = await page.locator('.group h2 span:first-child').allTextContents();
        assert.equal(new Set(titles).size, titles.length, '묶음 이름은 겹치지 않는다');
        assert.ok(!titles.some(title => title.includes(',')), titles.join());
        assert.equal(await page.inputValue('.tile[data-code="100011"] select'), '반도체', '선택 상자는 묶인 묶음 이름');
        // 고른 단어는 맨 앞으로, 나머지 단어는 그대로(2026-12-12)
        await page.selectOption('.tile[data-code="100011"] select', '엔비디아');
        await page.waitForFunction(() => /→ 엔비디아, 반도체/.test(document.getElementById('toast').textContent));
        assert.equal(themeOf('100011'), '엔비디아, 반도체');
        await supply.configure(order(), supply.store.config().revision, undefined, { '100011': '반도체, 엔비디아' });
        await reloadAll(); await page.waitForTimeout(500);
        const dragOnto = (from, to) => page.locator(`.tile[data-code="${from}"] .grip`).dragTo(page.locator(`.tile[data-code="${to}"] .th .name`));
        const asked = [];
        const answer = accept => page.once('dialog', dialog => { asked.push(dialog.message()); return accept ? dialog.accept() : dialog.dismiss(); });
        await page.setViewportSize({ width: 1500, height: 4000 }); // 먼 묶음까지 스크롤 없이 끈다
        // 같은 묶음 안에서는 순서만(테마명 그대로, 묻지 않음)
        await dragOnto('100011', '100001');
        await page.waitForFunction(() => /순서를 옮겼습니다/.test(document.getElementById('toast').textContent));
        assert.equal(themeOf('100011'), '반도체, 엔비디아');
        assert.equal(order().indexOf('100011') + 1, order().indexOf('100001'));
        // 여러 단어 종목을 다른 묶음에 놓으면 먼저 묻는다
        answer(false); await dragOnto('100011', '100014'); await page.waitForTimeout(800);
        assert.equal(themeOf('100011'), '반도체, 엔비디아', '취소하면 그대로');
        answer(true); await dragOnto('100011', '100014');
        await page.waitForFunction(() => /→ 수소차/.test(document.getElementById('toast').textContent));
        assert.equal(themeOf('100011'), '수소차');
        assert.equal(asked.length, 2); assert.match(asked[0], /반도체, 엔비디아.*수소차/);
        await page.setViewportSize({ width: 1500, height: 900 });
        await supply.configure(order(), supply.store.config().revision, undefined, backup);
        await reloadAll();
        await page.waitForFunction(() => ![...document.querySelectorAll('.group h2 span:first-child')].some(el => el.textContent === '수소차'));

        // ---- 임의 묶음 그룹1~5(2026-12-09): 테마 선택 상자에 늘 있고, 고른 종목끼리 묶인다
        const options = await page.locator('.tile[data-code="100020"] select option').allTextContents();
        assert.deepEqual(options.slice(-7), ['그룹1', '그룹2', '그룹3', '그룹4', '그룹5', '테마 없음', '＋ 새 테마…']);
        assert.ok(options.includes('등록만된테마') && options.includes('바이오'), '지금 보이는 종목에 없는 등록 테마도 고를 수 있다: ' + options);
        assert.equal(new Set(options).size, options.length, '선택지는 겹치지 않는다');
        const earlier = ['100020', '100021'].map(code => supply.store.config().stocks.find(s => s.code === code).theme || '');
        for (const code of ['100020', '100021']) {
            await page.selectOption(`.tile[data-code="${code}"] select`, '그룹2');
            await page.waitForFunction(code => document.querySelector(`.tile[data-code="${code}"]`)?.closest('.group').querySelector('h2 span').textContent === '그룹2', code, { timeout: 5000 });
        }
        assert.equal(await page.locator('.group', { has: page.locator('h2 span', { hasText: '그룹2' }) }).locator('.tile').count(), 2);
        assert.equal((await page.locator('.tile[data-code="100020"] select option').allTextContents()).filter(text => text === '그룹2').length, 1, '선택지는 겹치지 않는다');
        await supply.configure(order(), supply.store.config().revision, undefined, { '100020': earlier[0], '100021': earlier[1] });
        await reloadAll();
        await page.waitForFunction(() => ![...document.querySelectorAll('.group h2 span:first-child')].some(el => el.textContent === '그룹2'));

        // 거르기 중에는 이동 못 함
        await page.fill('#filter', '해운');
        assert.equal(await page.locator('.tile').count(), 1);
        assert.match(await page.textContent('#hint'), /이동할 수 없습니다/);
        await page.fill('#filter', '');

        // ---- 순위 탭: 순번 · 순위 표시 · 미등록
        await page.click('[data-tab="rank"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 5);
        await page.waitForTimeout(600);
        const rows = () => page.locator('.tile').evaluateAll(list => list.map(el => [el.closest('.group').dataset.rank, el.querySelector('.no').textContent, el.dataset.code]));
        const badges = code => page.locator(`.group[data-rank="turnover"] .tile[data-code="${code}"] .badge`).allTextContents();
        // 두 순위를 섞지 않는다: 묶음이 나뉘고 순번은 그 목록의 순위, 겹치는 종목은 양쪽에
        assert.deepEqual(await rows(), [['turnover', '1', '100003'], ['turnover', '2', '999999'], ['turnover', '3', '100001'], ['views', '1', '100001'], ['views', '2', '100007']]);
        assert.deepEqual(await page.locator('.group h2 span:first-child').allTextContents(), ['거래대금 순위', '실시간 조회순위']);
        assert.deepEqual(await badges('100001'), ['대금 3위 · 조회 1위', '등록']);
        assert.deepEqual(await badges('999999'), ['대금 2위 · 조회 —', '미등록']);
        assert.equal(await page.locator('.tile[data-code="999999"] .info').textContent(), '미등록 · 저장 자료 없음');
        // ---- 시장 구분(2026-12-10): 이름 왼쪽에 K(코스피) · Q(코스닥), 순위에만 있는 종목은 저장된 목록에서, 모르면 표시하지 않는다
        const mark = code => page.locator('.tile[data-code="' + code + '"] .th .mk').allTextContents();
        assert.deepEqual(await mark('999999'), ['Q'], '순위에만 있는 종목도 저장된 목록으로 시장을 표시');
        assert.deepEqual(await mark('100003'), [], '시장을 모르는 종목은 표시하지 않는다');
        assert.equal(await page.evaluate(() => { const th = document.querySelector('.tile[data-code="999999"] .th'); return th.querySelector('.mk').nextElementSibling.className; }), 'name', '시장 표시는 이름 바로 왼쪽');
        await page.click('[data-view="views"]');
        assert.deepEqual(await rows(), [['views', '1', '100001'], ['views', '2', '100007']]);
        await page.click('[data-view="turnover"]');
        assert.deepEqual((await rows()).map(r => r[2]), ['100003', '999999', '100001']);
        await page.reload();
        await page.click('[data-tab="rank"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 3);
        assert.equal(await page.getAttribute('[data-view="turnover"]', 'class'), 'on', '선택은 이 PC에 남는다');
        await page.click('[data-view="all"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 5);
        await page.waitForTimeout(600);
        await shot(page, '4-rank');
        // 순위가 바뀌어도 칸은 제자리, 순번만 바뀐다. 순위 보기 단추를 누르면 그 묶음이 지금 순위대로 다시 놓인다.
        tracking.setRank('turnover', [{ stk_cd: '100001', stk_nm: '시험종목1' }, { stk_cd: '100003', stk_nm: '시험종목3' }, { stk_cd: '100008', stk_nm: '시험종목8' }]);
        await reloadAll();
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100008"]'));
        assert.deepEqual((await rows()).map(r => [r[1], r[2]]), [['2', '100003'], ['1', '100001'], ['3', '100008'], ['1', '100001'], ['2', '100007']]);
        assert.equal(await page.locator('#sortRank').count(), 0, '순위순 정렬 단추는 없다');
        await page.click('[data-view="turnover"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 3);
        assert.deepEqual((await rows()).map(r => r[1]), ['1', '2', '3'], '대금순위만을 누르면 그 순위대로');
        await page.click('[data-view="all"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length === 5);
        assert.deepEqual((await rows()).map(r => r[1]), ['1', '2', '3', '1', '2'], '모두를 누르면 두 묶음 모두');
        await page.click('[data-tab="reg"]');
        assert.equal(await page.isVisible('#rankView'), false, '등록 탭에는 순위 보기 선택이 없다');
        assert.equal(await page.getAttribute('#filter', 'placeholder'), '테마 · 종목 찾기');
        await page.click('[data-tab="rank"]');
        await page.waitForTimeout(1000); // 탭 전환 조회가 끝난 뒤에 다음 확인

        // ---- 장중에 숨겨 두고 마감 뒤에 다시 보면 1분 주기를 기다리지 않고 바로 읽는다(2026-12-08)
        const hide = value => page.evaluate(value => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }, value);
        await hide(true); await page.waitForTimeout(300); // 숨기기 직전에 이미 나간 조회가 끝나길 기다린 뒤부터 센다
        const beforeHide = requests.length; await page.waitForTimeout(500);
        assert.equal(requests.length, beforeHide, '숨길 때는 읽지 않는다');
        fs.appendFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-08', '100001_AL.jsonl'), JSON.stringify(['p', '20261208195900', 99, 63456, 9]) + '\n');
        clock.t = at('2026-12-08T21:00:00');
        await hide(false);
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] .info').textContent === '현재가 63,456', null, { timeout: 5000 });

        // ---- 장 마감 뒤: 자동 갱신 멈춤 표시
        clock.t = at('2026-12-08T21:00:00');
        await reloadAll();
        await page.waitForFunction(() => /갱신 멈춤/.test(document.getElementById('main').dataset.state));

        // ---- 다음 날 장 시작 전에는 직전 장을 보여 주고, 08:00이 되면 당일로 넘어간다(2026-12-09)
        await page.click('[data-tab="reg"]');
        clock.t = at('2026-12-09T07:30:00');
        await reloadAll();
        await page.waitForFunction(() => /직전 장 2026-12-08/.test(document.getElementById('main').dataset.state));
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] .info')?.textContent === '현재가 63,456', null, { timeout: 5000 });
        await page.waitForTimeout(500);
        painted = await paintOf('100001');
        assert.ok(painted.priceLine > 50 && painted.strengthRed + painted.strengthBlue > 40, '직전 장 그림 ' + JSON.stringify(painted));
        // 지난날을 선으로 읽은 뒤 캔들이 저장되면, 창을 다시 볼 때 새로고침 없이 캔들로 바뀐다
        minuteStore.save('100001_AL', '20261208', [{ cntr_tm: '20261208100000', open_pric: '64000', cur_prc: '65000', high_pric: '65100', low_pric: '63900', trde_qty: '1' }], null);
        await hide(false);
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] .info')?.textContent === '현재가 65,000', null, { timeout: 5000 });
        // 장 시작 전의 체결강도 범위는 직전 장의 마지막 값으로 고른다
        await page.selectOption('#strong', 'ge100');
        const before0900 = stocks.map(s => s.code).filter(code => strength.stored(code, '2026-12-08').at(-1)?.value >= 100).sort();
        assert.ok(before0900.length > 0 && before0900.length < 24, '직전 장 거르기 시험 자료 ' + before0900.length);
        assert.deepEqual(await shownCodes(), before0900);
        await page.selectOption('#strong', '');
        await page.click('#more');
        await page.waitForFunction(() => /2026-12-07 ~ 2026-12-08/.test(document.getElementById('main').dataset.state));
        await page.click('#today');
        await page.waitForFunction(() => /직전 장 2026-12-08/.test(document.getElementById('main').dataset.state));
        clock.t = at('2026-12-09T08:00:10'); // 08:00이 지나도 오늘 자료가 아직 없으면 직전 장 그대로
        await reloadAll();
        await page.waitForTimeout(1000);
        assert.match(await page.getAttribute('#main', 'data-state'), /직전 장 2026-12-08/);
        fs.mkdirSync(path.join(root, 'kiwoom-strength-live', '2026-12-09'), { recursive: true });
        fs.writeFileSync(path.join(root, 'kiwoom-strength-live', '2026-12-09', '100001_AL.jsonl'), JSON.stringify(['p', '20261209080000', 100, 64567, 1]) + '\n');
        clock.t = at('2026-12-09T08:01:10');
        await hide(false);
        await page.waitForFunction(() => /당일 2026-12-09/.test(document.getElementById('main').dataset.state), null, { timeout: 5000 });
        await page.waitForFunction(() => document.querySelector('.tile[data-code="100001"] .info')?.textContent === '현재가 64,567', null, { timeout: 5000 });
        assert.equal(await page.locator('.tile[data-code="100002"] .info').textContent(), '저장 자료 없음', '장이 시작하면 오늘 자료만');
        fs.rmSync(path.join(root, 'kiwoom-strength-live', '2026-12-09'), { recursive: true });
        clock.t = at('2026-12-08T21:00:00');
        await reloadAll();
        await page.waitForFunction(() => /당일 2026-12-08/.test(document.getElementById('main').dataset.state));

        // ---- 고른 탭 · 체결강도 범위 · 열 · 순위 보기는 창을 다시 읽어도 남는다(2026-12-09)
        await page.click('[data-tab="rank"]');
        await page.click('[data-view="views"]');
        await page.selectOption('#strong', 'ge50');
        await page.selectOption('#cols', '6');
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll('.tile .no').length > 0);
        assert.deepEqual([await page.getAttribute('[data-tab="rank"]', 'class'), await page.getAttribute('[data-view="views"]', 'class'), await page.inputValue('#strong'), await page.inputValue('#cols')], ['on', 'on', 'ge50', '6']);
        assert.equal(await page.getAttribute('[data-tab="reg"]', 'class'), '');
        assert.equal(await page.locator('.group[data-rank="turnover"]').count(), 0, '저장한 순위 보기로 열린다');
        // 다른 PC(저장값이 없는 새 브라우저)에서 같은 계정으로 열어도 같은 설정이다
        await page.waitForTimeout(500);
        const other = await browser.newContext({ viewport: { width: 1500, height: 900 } });
        await other.addCookies([{ name: 'sid', value: 'admin', url: base }]);
        const second = await other.newPage();
        second.on('pageerror', error => errors.push(error.message));
        await second.goto(base + '/multi-tracking.html');
        await second.waitForFunction(() => document.querySelectorAll('.tile .no').length > 0);
        assert.deepEqual([await second.getAttribute('[data-tab="rank"]', 'class'), await second.getAttribute('[data-view="views"]', 'class'), await second.inputValue('#strong'), await second.inputValue('#cols')], ['on', 'on', 'ge50', '6']);
        // 메인 화면 설정처럼 계정이 달라도 같은 값이다
        const another = await browser.newContext();
        await another.addCookies([{ name: 'sid', value: 'user', url: base }]);
        const third = await another.newPage();
        await third.goto(base + '/multi-tracking.html');
        await third.waitForFunction(() => document.querySelectorAll('.tile .no').length > 0);
        assert.deepEqual([await third.getAttribute('[data-tab="rank"]', 'class'), await third.inputValue('#strong'), await third.inputValue('#cols')], ['on', 'ge50', '6'], '설정 파일은 계정 공통');
        await other.close(); await another.close();
        await page.selectOption('#strong', ''); await page.selectOption('#cols', '4'); await page.click('[data-view="all"]'); await page.click('[data-tab="reg"]');
        await page.waitForTimeout(800);

        // ---- 추세 필터(2026-12-09): 체결강도 · 프로그램이 같은 방향인 종목만. 켜면 체결강도 범위는 전체로 잠기고 끄면 돌아온다.
        await page.click('[data-tab="reg"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile').length >= 5);
        const trendTileCodes = () => page.locator('.tile').evaluateAll(list => list.map(el => el.dataset.code));
        assert.deepEqual([await page.isDisabled('#maS'), await page.isDisabled('#maP'), await page.isDisabled('#bars'), await page.isDisabled('#hits')], [true, true, true, true], '추세 전체면 이평 · 봉 수 · 횟수 설정 비활성');
        assert.deepEqual([await page.inputValue('#maS'), await page.inputValue('#maP'), await page.inputValue('#bars'), await page.inputValue('#hits')], ['5', '5', '3', '2'], '기본은 3번 중 2회(2026-12-11 분석 추천값)');
        assert.deepEqual(await page.evaluate(() => ['maS', 'maP', 'bars', 'hits'].map(id => [...document.getElementById(id).options].filter(option => option.classList.contains('rec')).map(option => option.value).join())), ['20', '20', '3', '2'], '추천값은 굵게 표시');
        const widthOf = code => page.locator(`.tile[data-code="${code}"]`).evaluate(el => Math.round(el.getBoundingClientRect().width));
        const widthAll = await widthOf('100010');
        await page.selectOption('#strong', 'ge50');
        await page.selectOption('#trend', 'up');
        assert.deepEqual([await page.inputValue('#method'), await page.inputValue('#gap'), await page.inputValue('#angleS'), await page.inputValue('#angleP')], ['B', '20', '15', '15'], '처음 방식은 B(길이 20 · 15° · 15°)');
        await page.selectOption('#method', 'A'); // 아래는 A 방식의 확인
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100010"]') && !document.querySelector('.tile[data-code="100011"]'));
        assert.deepEqual([await page.isDisabled('#strong'), await page.inputValue('#strong'), await page.isDisabled('#maS'), await page.isDisabled('#hits')], [true, '', false, false], '켜면 체결강도 범위는 전체로 잠기고 이평 설정은 켜진다');
        const holdBox = await page.locator('#bars').boundingBox(), wordBox = await page.locator('#trendWord').boundingBox();
        assert.ok(Math.abs(holdBox.y - wordBox.y) < 12, '봉 수 선택은 첫째 줄(추세 글자와 같은 줄)');
        assert.equal(await page.locator('#twoLabel').count(), 0, '둘째 줄의 체크박스는 없다');
        assert.equal(await page.locator('.legend').textContent().then(text => /끌면 확대/.test(text)), false, '확대 안내 문구는 없다');
        // x봉 중 y회: 마지막 3분만 반등한 100012는 5봉 중 3회까지는 잡히고 4회부터는 빠진다
        const has = code => trendTileCodes().then(list => list.includes(code));
        await page.selectOption('#maS', '3'); await page.selectOption('#maP', '3'); await page.selectOption('#bars', '5'); await page.selectOption('#hits', '3'); await page.waitForTimeout(200);
        const groupTops = await page.evaluate(() => [...document.querySelectorAll('.group')].map(group => Math.round(group.getBoundingClientRect().top)));
        assert.ok(groupTops.length >= 2 && new Set(groupTops).size === groupTops.length, '거르는 중에도 다른 테마는 같은 줄에 놓이지 않는다: ' + groupTops);
        assert.equal(await has('100012'), true, '이평 3분 · 5봉 중 3회: 3분 반등 종목도 잡힌다(연속이 아니어도 된다)');
        await page.selectOption('#hits', '4'); await page.waitForTimeout(200);
        assert.deepEqual([await has('100012'), await has('100010')], [false, true], '5봉 중 4회: 3분 반등은 빠지고 꾸준히 오른 종목은 남는다');
        await page.selectOption('#bars', '3'); await page.waitForTimeout(200);
        assert.equal(await page.inputValue('#hits'), '3', '봉 수를 줄이면 횟수도 그 수로 낮아진다');
        assert.equal(await page.evaluate(() => [...document.querySelector('#hits').options].find(option => option.value === '4').disabled), true, '봉 수보다 큰 횟수는 고를 수 없다');
        assert.equal(await has('100012'), true, '3봉 중 3회: 반등 3분이 막 채워졌다');
        await page.selectOption('#bars', '5'); await page.selectOption('#hits', '3'); await page.waitForTimeout(200);
        assert.deepEqual(await page.locator('#maS option').allTextContents().then(list => [list.length, list[0], list.at(-1)]), [19, '2', '20'], '이평은 2~20을 1분 단위로 고른다');
        await page.selectOption('#maS', '2'); await page.selectOption('#maP', '2'); await page.waitForTimeout(200);
        assert.ok(await has('100010') && !await has('100011'), '이평 2분에서도 오르는 종목만 잡힌다');
        await page.selectOption('#maS', '3'); await page.selectOption('#maP', '3'); await page.waitForTimeout(200);
        assert.ok(Math.abs(await widthOf('100010') - widthAll) <= 2, '추세 필터를 켜도 카드 크기는 그대로다: ' + widthAll + ' → ' + await widthOf('100010'));
        assert.ok((await trendTileCodes()).includes('100010') && !(await trendTileCodes()).includes('100011'), '5봉 중 3회 조건에서도 꾸준히 오르는 종목은 남는다');
        await page.selectOption('#trend', 'down');
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]') && !document.querySelector('.tile[data-code="100010"]'));
        await page.selectOption('#maS', '10'); await page.selectOption('#maP', '5'); await page.selectOption('#bars', '6'); await page.selectOption('#hits', '2');
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0);
        assert.deepEqual([await page.inputValue('#trend'), await page.inputValue('#maS'), await page.inputValue('#maP'), await page.inputValue('#bars'), await page.inputValue('#hits'), await page.isDisabled('#strong')], ['down', '10', '5', '6', '2', true], '추세 설정은 창을 다시 열어도 남는다');
        await page.selectOption('#trend', 'all');
        assert.deepEqual([await page.inputValue('#strong'), await page.isDisabled('#strong'), await page.isDisabled('#maS'), await page.isDisabled('#hits')], ['ge50', false, true, true], '끄면 고른 체결강도 범위로 돌아오고 이평 설정은 다시 잠긴다');
        await page.selectOption('#trend', 'up'); await page.selectOption('#maS', '3'); await page.selectOption('#maP', '3'); await page.selectOption('#bars', '5'); await page.selectOption('#hits', '3');
        // ---- B 방식(2026-12-11): '측정' 봉 앞과 이은 기울기. 세로 1칸은 종목별 평소 1분 변화(서버 계산). 이평은 쓰지 않는다.
        assert.deepEqual([await page.inputValue('#method'), await page.inputValue('#gap'), await page.inputValue('#angleS'), await page.inputValue('#angleP'), await page.inputValue('#step')], ['A', '20', '15', '15', '1'], '위에서 A로 바꿔 둔 상태, B의 처음 값은 길이 20 · 15° · 15°, 시작 간격 1');
        await page.selectOption('#maS', '5'); await page.selectOption('#maP', '5'); await page.selectOption('#bars', '1'); await page.waitForTimeout(200);
        const shown = () => page.evaluate(() => [document.querySelector('.trend .ma').offsetWidth > 0, document.querySelector('.trend .slope').offsetWidth > 0]);
        assert.deepEqual(await shown(), [true, false], 'A면 이평 설정만 보인다');
        // 100012는 9분 내리고 마지막 3분 반등한다. 이 자료의 평소 1분 변화(지난날 + 오늘의 중앙값)는 체결강도 0.5%p · 프로그램 9,000주다.
        const cellsOf = (await tracking.data({ date: '2026-12-08', codes: '100012' })).stocks['100012'].cell;
        assert.deepEqual(cellsOf, { s: 0.5, p: 9000 }, '세로 1칸은 1분 변화 크기의 중앙값');
        await page.selectOption('#method', 'B'); await page.selectOption('#gap', '8'); await page.selectOption('#angleS', '0'); await page.selectOption('#angleP', '0'); await page.waitForTimeout(200);
        assert.deepEqual(await shown(), [false, true], 'B면 측정 · 기울기만 보인다');
        assert.ok((await page.locator('#step').boundingBox()).x < (await page.locator('#gap').boundingBox()).x, '시작 간격이 측정 길이보다 앞');
        assert.deepEqual(await page.locator('#angleS option').allTextContents(), ['0°', '5°', '10°', '15°', '20°', '25°', '30°', '35°', '40°', '45°', '50°', '55°', '60°']);
        // 마지막 봉과 8분 앞 봉: 체결강도 +1.5%p = 세로 3칸 / 가로 8칸 → 약 21°. 프로그램 +9,000주 = 1칸 / 8칸 → 약 7°
        assert.equal(await has('100012'), true, '0°: 조금이라도 올랐으면 통과');
        await page.selectOption('#angleS', '20'); await page.selectOption('#angleP', '5'); await page.waitForTimeout(200);
        assert.equal(await has('100012'), true, '체결강도 약 21° · 프로그램 약 7°는 20° · 5° 이상에 든다');
        await page.selectOption('#angleS', '25'); await page.waitForTimeout(200);
        assert.deepEqual([await has('100012'), await has('100010')], [false, true], '체결강도 25° 이상에서는 빠지고 가파르게 오른 종목은 남는다');
        await page.selectOption('#angleS', '20'); await page.selectOption('#angleP', '10'); await page.waitForTimeout(200);
        assert.equal(await has('100012'), false, '프로그램 각도는 체결강도와 따로 판정한다');
        // 확인 간격: 마지막 3분만 반등한 100012(A, 이평 3)는 연달은 3번은 모두 오르지만 3봉씩 건너뛰면 한 번뿐이다
        await page.selectOption('#method', 'A'); await page.selectOption('#maS', '3'); await page.selectOption('#maP', '3'); await page.selectOption('#bars', '3'); await page.selectOption('#hits', '2'); await page.waitForTimeout(200);
        assert.equal(await has('100012'), true, '확인 간격 1: 3번 중 2회');
        await page.selectOption('#step', '3'); await page.waitForTimeout(200);
        assert.deepEqual([await has('100012'), await has('100010')], [false, true], 'A: 3봉 간격으로 확인하면 반등 3분은 한 번만 걸린다');
        // B에도 같은 확인 간격: 측정 2봉 · 0°로 지금 · 3 · 6봉 전을 보면 100012는 한 번만 오른다
        await page.selectOption('#method', 'B'); await page.selectOption('#gap', '2'); await page.selectOption('#angleS', '0'); await page.selectOption('#angleP', '0'); await page.waitForTimeout(200);
        assert.deepEqual([await has('100012'), await has('100010')], [false, true], 'B: 3봉 간격 확인');
        await page.selectOption('#step', '1'); await page.waitForTimeout(200);
        assert.equal(await has('100012'), true, 'B: 연달은 확인이면 3번 중 2회를 채운다');
        // 창 크기 · 열 수가 달라도 결과는 같다
        const passed = (await trendTileCodes()).sort(), size = page.viewportSize(), cols = await page.inputValue('#cols');
        await page.setViewportSize({ width: 1000, height: 700 }); await page.selectOption('#cols', '2'); await page.waitForTimeout(300);
        assert.deepEqual((await trendTileCodes()).sort(), passed, '창 크기 · 열 수는 판정에 영향이 없다');
        await page.setViewportSize(size); await page.selectOption('#cols', cols);
        await page.selectOption('#trend', 'down'); await page.selectOption('#angleS', '15'); await page.selectOption('#angleP', '0');
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]') && !document.querySelector('.tile[data-code="100010"]'));
        assert.deepEqual([await page.locator('#angleS option:checked').textContent(), await page.locator('#angleP option:checked').textContent(), await page.locator('#angleWord').textContent()], ['−15°', '0°', '이하'], '동반 하락은 −각도 이하');
        // C 방식(2026-12-13): 0은 '조금이라도 오름'이라 B 0°와 같은 종목이 남는다. 값을 키우면 줄고, 하락 설명이 바뀐다
        await page.selectOption('#trend', 'up'); await page.selectOption('#method', 'B'); await page.selectOption('#angleS', '0'); await page.selectOption('#angleP', '0');
        await page.waitForTimeout(300);
        const anyRise = (await trendTileCodes()).sort();
        await page.selectOption('#method', 'C'); await page.selectOption('#rateS', '0'); await page.selectOption('#rateP', '0'); await page.waitForTimeout(300);
        const anyRiseC = (await trendTileCodes()).sort();
        // B는 지난날 1분 변화가 20개 미만이면(세로 1칸 없음) 판정하지 않지만 C는 그날 축만 있으면 판정한다. 그래서 B 0°의 종목은 C 0%에도 모두 있다
        assert.ok(anyRise.every(code => anyRiseC.includes(code)) && anyRiseC.length > anyRise.length, 'C 0% ⊇ B 0°: ' + anyRise + ' / ' + anyRiseC);
        assert.equal(await page.isVisible('#rateS'), true); assert.equal(await page.isVisible('#angleS'), false, 'C에는 각도 칸이 없다');
        assert.equal(await page.locator('#rateS option.rec').textContent(), '0.25%', '처음 값은 굵게');
        assert.equal(await page.locator('#rateP option.rec').textContent(), '0.4%');
        await page.selectOption('#rateS', '2'); await page.selectOption('#rateP', '2'); await page.waitForTimeout(300);
        assert.ok((await trendTileCodes()).length <= anyRiseC.length, '기준을 키우면 늘지 않는다');
        await page.selectOption('#trend', 'down'); await page.waitForTimeout(200);
        assert.equal(await page.locator('#rateWord').textContent(), '이하'); assert.equal(await page.locator('#rateS option[value="0.25"]').textContent(), '−0.25%');
        await page.selectOption('#trend', 'down'); await page.selectOption('#method', 'B'); await page.selectOption('#angleS', '15'); await page.selectOption('#angleP', '0');
        await page.waitForTimeout(300);
        await page.selectOption('#step', '12');
        for (const width of [1646, 1250]) {
            await page.setViewportSize({ width, height: 900 });
            for (const method of ['A', 'C', 'B']) {
                await page.selectOption('#method', method);
                assert.equal(await page.isVisible('#trendWord'), true, width + 'px 동반 하락 앞의 "추세" 글자'); // 2026-12-13 좁은 창에서 숨겼다가 되살림
                assert.ok(await page.evaluate(() => { const row = document.querySelector('header .row.ctl'); const middles = [...row.children].filter(el => el.offsetWidth).map(el => el.offsetTop + el.offsetHeight / 2); return Math.max(...middles) - Math.min(...middles) <= 4; }), width + 'px ' + method + ' 방식: 둘째 줄은 한 줄');
            }
        }
        await page.setViewportSize(size);
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0);
        assert.deepEqual([await page.inputValue('#method'), await page.inputValue('#gap'), await page.inputValue('#angleS'), await page.inputValue('#angleP'), await page.inputValue('#step'), await page.inputValue('#trend')], ['B', '2', '15', '0', '12', 'down'], 'B 설정과 확인 간격은 창을 다시 열어도 남는다');
        await page.selectOption('#step', '1');
        await page.selectOption('#method', 'A'); await page.selectOption('#trend', 'up'); await page.selectOption('#maS', '3'); await page.selectOption('#maP', '3'); await page.selectOption('#bars', '5'); await page.selectOption('#hits', '3');
        await page.selectOption('#trend', 'all'); await page.selectOption('#strong', '');
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 25);

        // ---- 수급 오른쪽 세로축(2026-12-09): 종목수급 카드와 같은 단위(주 · 천주)로 최대 · 0 · 최소를 세로축 자리에 쓴다
        const axisTexts = await page.evaluate(() => window.__texts.filter(([text, x, width]) => x > width - 40 && /^-?[0-9,]+(천주|주)$|^0$/.test(text)).map(item => item[0]));
        assert.ok(axisTexts.some(text => /천주$/.test(text)) && axisTexts.includes('0'), '수급 세로축에 천주 단위 수치와 0이 쓰인다: ' + axisTexts.slice(0, 6));
        // 금액 보기(2026-12-10): 세로축이 억 · 만 단위로 바뀌고 수량으로 돌리면 천주로 돌아온다. 설정은 다시 열어도 남는다
        await page.evaluate(() => { window.__texts.length = 0; });
        await page.selectOption('#unit', 'amt');
        await page.waitForTimeout(600);
        const amountTexts = await page.evaluate(() => window.__texts.filter(([text, x, width]) => x > width - 40 && /^-?[0-9.,]+(천|만|십만|백만|천만|억|십억|백억|천억|조|원)$/.test(text)).map(item => item[0]));
        assert.ok(amountTexts.some(text => /억$/.test(text)) && !amountTexts.some(text => /천주$/.test(text)), '금액 보기: 수급 세로축이 십억 · 억 단위: ' + amountTexts.slice(0, 5));
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0);
        assert.equal(await page.inputValue('#unit'), 'amt', '수급 단위 선택은 창을 다시 열어도 남는다');
        await page.selectOption('#unit', 'qty');
        assert.equal(await page.locator('#bars option').count(), 50, '봉 수는 1~50');
        // ---- 핀(2026-12-09): 누른 종목은 추세 조건에 걸려도 늘 보이고(찾기에는 숨음), 창을 다시 열어도 남는다
        const pinOf = code => page.locator('.tile[data-code="' + code + '"] .pin');
        await page.click('[data-tab="reg"]');
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 25);
        assert.deepEqual([await page.locator('.tile[data-code="100001"] .th .mk').allTextContents(), await page.locator('.tile[data-code="100002"] .th .mk').allTextContents(), await page.locator('.tile[data-code="100003"] .th .mk').count()], [['K'], ['Q'], 0], '등록 종목은 등록 때 저장한 시장(K · Q)을 이름 왼쪽에 표시');
        assert.equal(await pinOf('100011').getAttribute('aria-pressed'), 'false', '처음엔 핀이 눌려 있지 않다');
        const pinBox = await pinOf('100011').boundingBox(), tileBox = await page.locator('.tile[data-code="100011"]').boundingBox();
        assert.ok(pinBox.x + pinBox.width > tileBox.x + tileBox.width - 12 && pinBox.y < tileBox.y + 24, '핀은 카드 오른쪽 위');
        await pinOf('100011').click();
        assert.equal(await pinOf('100011').getAttribute('aria-pressed'), 'true');
        await page.selectOption('#trend', 'up');
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100010"]') && !!document.querySelector('.tile[data-code="100011"]'));
        assert.ok(await has('100011') && await has('100010'), '추세 상승 조건에서도 핀 종목(하락 중)은 남는다');
        await page.fill('#filter', '없는이름');
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 0);
        assert.equal(await page.locator('.tile').count(), 0, '찾기에는 핀 종목도 숨는다');
        await page.fill('#filter', '');
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]'));
        await page.reload();
        await page.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]'));
        assert.deepEqual([await pinOf('100011').getAttribute('aria-pressed'), await has('100011')], ['true', true], '핀은 창을 다시 열어도 남는다');
        await pinOf('100011').click();
        await page.waitForFunction(() => !document.querySelector('.tile[data-code="100011"]'));
        await page.selectOption('#trend', 'all');
        await page.waitForFunction(() => document.querySelectorAll('.tile').length === 25);

        assert.ok(Math.abs(await widthOf('100010') - widthAll) <= 2, '거름을 풀면 카드 폭이 원래대로: ' + widthAll + ' → ' + await widthOf('100010'));
        // ---- 앱 창(2026-12-10): 거르면 열 수를 줄이고 창 폭도 줄여 카드 크기를 그대로 두며, 풀면 창 폭을 되돌린다(앱이 resize-window 메시지로 창을 조절하는 것을 흉내)
        {
            const appContext = await browser.newContext({ viewport: { width: 1500, height: 900 } });
            await appContext.addCookies([{ name: 'sid', value: 'admin', url: base }]);
            await appContext.addInitScript(start => { const real = Date.now.bind(Date), offset = start - real(); Date.now = () => real() + offset; }, clock.t);
            await appContext.addInitScript(() => { window.chrome = { webview: { postMessage: message => window.__host(String(message)) } }; });
            const app = await appContext.newPage();
            app.on('pageerror', error => errors.push(error.message));
            const posted = [];
            await app.exposeFunction('__host', async message => {
                const found = /^resize-window:(-?\d+),(-?\d+),(\d+),(\d+)$/.exec(message);
                if (!found) return;
                posted.push(message);
                const size = app.viewportSize();
                await app.setViewportSize({ width: size.width + Number(found[1]), height: size.height });
                await app.evaluate(() => dispatchEvent(new Event('rank-native-resize-complete')));
            });
            await app.goto(base + '/multi-tracking.html');
            await app.waitForFunction(() => document.querySelectorAll('.tile').length === 25);
            const shipCode = await app.evaluate(() => [...document.querySelectorAll('.group')].find(group => group.querySelector('h2 span').textContent === '조선').querySelector('.tile').dataset.code);
            const appTile = () => app.locator('.tile[data-code="' + shipCode + '"]').evaluate(el => Math.round(el.getBoundingClientRect().width));
            const settle = async () => { await app.waitForTimeout(900); };
            const tile0 = await appTile(), width0 = app.viewportSize().width;
            assert.equal(posted.length, 0, '거르지 않으면 창을 건드리지 않는다');
            await app.fill('#filter', '조선');
            await app.waitForFunction(() => document.querySelectorAll('.tile').length < 25);
            await settle();
            assert.ok(app.viewportSize().width < width0 - 300, '거르면 창 폭이 줄어든다: ' + width0 + ' → ' + app.viewportSize().width);
            assert.ok(Math.abs(await appTile() - tile0) <= 6, '창을 줄여도 카드 크기는 그대로다: ' + tile0 + ' → ' + await appTile());
            const filteredBox = await app.evaluate(() => { const group = document.querySelector('.group'), main = document.getElementById('main'); return [Math.round(group.getBoundingClientRect().width), main.clientWidth]; });
            assert.ok(filteredBox[0] >= filteredBox[1] - 24, '가장 큰 묶음이 한 줄을 채운다(오른쪽이 비지 않는다): ' + filteredBox);
            await app.fill('#filter', '');
            await app.waitForFunction(() => document.querySelectorAll('.tile').length === 25);
            await settle();
            assert.ok(Math.abs(app.viewportSize().width - width0) <= 20, '풀면 창 폭이 되돌아온다: ' + width0 + ' → ' + app.viewportSize().width);
            assert.ok(Math.abs(await appTile() - tile0) <= 6, '되돌린 뒤에도 카드 크기는 그대로다: ' + tile0 + ' → ' + await appTile());
            // 수동 추가(2026-12-24 · 12-28 바꿈): 앱 창에서 거른 채 첫 핀을 넣으면 고른 열 수로 돌아오고, 그 뒤로 더 넣어도 열 수 · 창 폭 · 카드 크기는 그대로다
            {
                const colsBefore = await app.inputValue('#cols'); await app.selectOption('#cols', '12'); // 열을 넉넉히 둬야 보이는 종목 수가 열 수를 정한다
                await app.selectOption('#strong', 'ge100'); await settle();
                const state = () => app.evaluate(() => ({ cols: document.getElementById('cols').value, gridCols: document.getElementById('main').style.getPropertyValue('--cols'), tile: Math.round(document.querySelector('.tile').getBoundingClientRect().width), tiles: document.querySelectorAll('.tile').length }));
                const narrow = await state(), narrowWindow = app.viewportSize().width;
                await app.focus('#addPin');
                const hiddenCodes = await app.evaluate(() => [...document.querySelectorAll('#addPinMenu .opt .code')].map(el => el.textContent));
                assert.ok(hiddenCodes.length > 1 && narrow.tiles > 0, '걸러진 종목이 있다: ' + hiddenCodes.length + ' / 보임 ' + narrow.tiles);
                await app.fill('#addPin', hiddenCodes[0]); await app.press('#addPin', 'Enter');
                await app.waitForFunction(count => document.querySelectorAll('.tile').length === count, narrow.tiles + 1); await settle();
                const was = await state(), windowWas = app.viewportSize().width;
                assert.equal(was.gridCols, '12', '핀 종목이 보이면 줄이지 않고 고른 열 수(12) 그대로: ' + JSON.stringify([narrow, was]));
                assert.ok(narrow.gridCols !== '12' && windowWas > narrowWindow + 100, '핀이 없을 때는 맞는 종목 수로 줄어 있다가 첫 핀에서 돌아온다: ' + narrow.gridCols + ' / ' + narrowWindow + ' → ' + windowWas);
                // 핀 종목이 많은 묶음이 1열로 쌓이지 않는다(2026-12-28 사용자 신고): 묶음의 열 수는 종목 수와 고른 열 수 중 작은 쪽
                const wrongGroups = await app.evaluate(() => [...document.querySelectorAll('.group')].filter(group => Number(group.style.getPropertyValue('--cols')) !== Math.min(12, group.querySelectorAll('.tile').length)).map(group => group.querySelector('h2 span').textContent));
                assert.deepEqual(wrongGroups, [], '묶음 열 수는 min(고른 열 수, 보이는 종목 수)');
                for (const code of hiddenCodes.slice(1)) { await app.fill('#addPin', code); await app.press('#addPin', 'Enter'); }
                await app.waitForFunction(count => document.querySelectorAll('.tile').length === count, narrow.tiles + hiddenCodes.length); await settle();
                const now = await state();
                assert.equal(now.cols, was.cols, '고른 열 수 그대로'); assert.equal(now.gridCols, was.gridCols, '화면 열 수 그대로: ' + JSON.stringify([was, now]));
                assert.ok(Math.abs(now.tile - was.tile) <= 6, '카드 크기 그대로: ' + was.tile + ' → ' + now.tile);
                assert.ok(Math.abs(app.viewportSize().width - windowWas) <= 6, '핀을 더 넣어도 창 폭 그대로: ' + windowWas + ' → ' + app.viewportSize().width);
                for (const code of hiddenCodes) await app.click('.tile[data-code="' + code + '"] .pin');
                await app.waitForFunction(count => document.querySelectorAll('.tile').length === count, narrow.tiles); await app.selectOption('#strong', ''); await app.selectOption('#cols', colsBefore); await settle();
            }
            // 거른 채 창 키우기 · 거른 채 다시 열기(2026-12-14): 보이는 종목이 적어도 카드가 커지지 않는다
            const firstTile = () => app.locator('.tile').first().evaluate(el => Math.round(el.getBoundingClientRect().width));
            const wide = async () => { await app.setViewportSize({ width: 1900, height: 900 }); await settle(); };
            await wide();
            const card = await firstTile();
            await app.fill('#filter', '조선');
            await app.waitForFunction(() => document.querySelectorAll('.tile').length < 25);
            await settle();
            await wide(); // 거른 채 창을 키움(최대화)
            assert.ok(Math.abs(await firstTile() - card) <= 6, '거른 채 창을 키워도 카드는 고른 열 수의 크기다: ' + card + ' → ' + await firstTile());
            const before = app.viewportSize().width;
            await app.setViewportSize({ width: before - 200, height: 900 }); await settle();
            assert.ok(await firstTile() <= card + 6, '창을 줄여도 카드는 커지지 않는다');
            await app.fill('#filter', '');
            await app.waitForFunction(() => document.querySelectorAll('.tile').length === 25);
            await wide();
            await app.selectOption('#strong', 'ge100'); await app.selectOption('#cols', '12'); await settle();
            await wide();
            const card12 = await firstTile(), shown = await app.locator('.tile').count();
            assert.ok(shown > 0 && shown < 25, '거르기 시험 자료 ' + shown);
            for (const saved of [true, false]) { // 저장한 카드 폭이 있을 때와 처음 여는 때
                await app.setViewportSize({ width: 1900, height: 900 });
                if (!saved) await app.evaluate(() => localStorage.removeItem('multi-tracking-card'));
                await app.reload();
                await app.waitForFunction(count => document.querySelectorAll('.tile').length === count, shown);
                await settle();
                assert.ok(Math.abs(await firstTile() - card12) <= 6, '거른 채 다시 열어도 카드 크기는 같다(' + saved + '): ' + card12 + ' → ' + await firstTile());
            }
            await app.selectOption('#strong', ''); await app.selectOption('#cols', '4'); await app.waitForTimeout(800);
            await appContext.close();
        }

        // ---- 가격 오른쪽 등락률(2026-12-18): 최고 · 최저 · 현재가를 전일 종가(저장 일봉) 대비 %로 적는다. 일봉이 없는 종목은 적지 않는다
        {
            const labels = await page.evaluate(async () => {
                const seen = [], fill = CanvasRenderingContext2D.prototype.fillText;
                CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) { if (/^[+-]?\d+\.\d%$/.test(String(text))) seen.push(String(text)); return fill.call(this, text, ...rest); };
                document.querySelector('#unit').dispatchEvent(new Event('change'));
                await new Promise(done => setTimeout(done, 400));
                CanvasRenderingContext2D.prototype.fillText = fill; return seen;
            });
            assert.ok(labels.length >= 2, '가격 오른쪽에 등락률이 적힌다: ' + JSON.stringify(labels));
        }

        // ---- 서버가 연결을 잊으면(재시작) 안내
        await page.evaluate(() => sessionStorage.setItem('multi-tracking-token', 'f'.repeat(64)));
        await page.reload();
        await page.waitForFunction(() => /다시 누르세요/.test(document.getElementById('message').textContent));
        await page.selectOption('#height', '540'); await page.selectOption('#range', '30');
        await page.reload();
        assert.deepEqual([await page.inputValue('#height'), await page.inputValue('#range')], ['540', '30'], '선택은 이 PC에 남는다');

        // ---- 가로축(2026-12-09): 장중 오늘 칸은 지금 + 1시간(10분 단위 올림)까지만, 지난날과 장 마감 뒤는 08:00~20:00 전체
        // 서버 시계를 앞뒤로 옮기므로 시각마다 새 여는 토큰으로 새 창을 연다.
        const openAt = async time => {
            clock.t = at(time);
            const token = (await (await fetch(base + '/api/multi-tracking/window', { method: 'POST', headers: { cookie: 'sid=admin', 'Content-Type': 'application/json' }, body: '{}' })).json()).token;
            const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
            await ctx.addInitScript(start => { const real = Date.now.bind(Date), offset = start - real(); Date.now = () => real() + offset; }, clock.t);
            const p = await ctx.newPage(); p.on('pageerror', error => errors.push(error.message));
            await p.goto(base + '/multi-tracking.html#token=' + token);
            await p.waitForFunction(() => document.querySelectorAll('.tile').length === 25 && /갱신/.test(document.getElementById('main').dataset.state));
            await p.waitForTimeout(500);
            const edge = async fraction => {
                const b = await p.locator('.tile[data-code="100001"] .plot').boundingBox();
                await p.mouse.move(b.x + (b.width - 36) * fraction, b.y + 20);
                return p.locator('.tile[data-code="100001"] .info').textContent();
            };
            return { p, ctx, edge };
        };
        let morning = await openAt('2026-12-08T09:03:10');
        assert.match(await morning.edge(.999), /^12-08 10:(09|10) · /, '09:03이면 10:10까지');
        await morning.p.click('#more');
        await morning.p.waitForFunction(() => /2026-12-07 ~ 2026-12-08/.test(document.getElementById('main').dataset.state));
        assert.match(await morning.edge(.999), /^12-08 10:(09|10) · /, '더 불러와도 오늘 칸은 같은 끝');
        assert.match(await morning.edge(.25), /^12-07 1[0-9]:[0-9]{2} · /, '지난날 칸은 전체 폭(08:00~20:00)');
        await morning.ctx.close();
        const evening = await openAt('2026-12-08T21:00:00');
        assert.match(await evening.edge(.999), /^12-08 (19:5\d|20:00) · /, '장 마감 뒤는 20:00까지');
        // 장 마감 뒤에도 보고 있는 날(오늘)의 마지막 값으로 추세를 고른다(묵은 값 제외는 장중에만 적용)
        await evening.p.selectOption('#trend', 'up');
        await evening.p.waitForFunction(() => !!document.querySelector('.tile[data-code="100010"]') && !document.querySelector('.tile[data-code="100011"]'));
        await evening.p.selectOption('#trend', 'down');
        await evening.p.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]') && !document.querySelector('.tile[data-code="100010"]'));
        // B 방식도 장 마감 뒤에 같은 방향으로 고른다(마지막 값이 묵었어도 장이 끝난 날은 판단한다)
        await evening.p.selectOption('#method', 'B'); await evening.p.selectOption('#gap', '8'); await evening.p.selectOption('#angleS', '5'); await evening.p.selectOption('#angleP', '5');
        await evening.p.waitForFunction(() => !!document.querySelector('.tile[data-code="100011"]') && !document.querySelector('.tile[data-code="100010"]'));
        await evening.p.selectOption('#trend', 'up');
        await evening.p.waitForFunction(() => !!document.querySelector('.tile[data-code="100010"]') && !document.querySelector('.tile[data-code="100011"]'));
        // 수동 추가(2026-12-24): 걸러진 종목을 직접 골라 넣으면 조건과 상관없이 보이고, 칸의 핀으로 해제한다. 걸러지지 않는 전체에서는 상자가 숨는다
        {
            assert.equal(await evening.p.isVisible('#addPinBox'), true, '추세를 켜면 수동 추가 상자가 보인다');
            await evening.p.focus('#addPin');
            const options = await evening.p.evaluate(() => [...document.querySelectorAll('#addPinMenu .opt .code')].map(el => el.textContent));
            assert.ok(options.includes('100011') && !options.includes('100010'), '걸러진 종목만 후보: ' + options);
            // 자동완성(2026-12-28): 글자를 치면 이름 · 코드의 일부로 걸러 상자가 뜨고, 상자는 화면 안에서 다른 요소에 가려지지 않으며, 누르면 넣는다
            await evening.p.fill('#addPin', '00011'); await evening.p.waitForSelector('#addPinMenu .opt');
            const menuBox = await evening.p.evaluate(() => { const row = document.querySelector('#addPinMenu .opt'), box = row.getBoundingClientRect(); const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); return { inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, onTop: !!top?.closest('#addPinMenu'), names: [...document.querySelectorAll('#addPinMenu .opt')].length }; });
            assert.ok(menuBox.inside && menuBox.onTop && menuBox.names >= 1, '자동완성 상자가 보인다: ' + JSON.stringify(menuBox));
            await evening.p.fill('#addPin', '찾을수없는글자'); await evening.p.waitForSelector('#addPinMenu .none');
            await evening.p.fill('#addPin', '00011'); await evening.p.waitForSelector('#addPinMenu .opt');
            await evening.p.click('#addPinMenu .opt'); await evening.p.waitForSelector('.tile[data-code="100011"]');
            assert.equal(await evening.p.inputValue('#addPin'), '', '넣으면 입력칸을 비운다'); assert.equal(await evening.p.isHidden('#addPinMenu'), true, '넣으면 상자가 닫힌다');
            await evening.p.click('.tile[data-code="100011"] .pin'); await evening.p.waitForFunction(() => !document.querySelector('.tile[data-code="100011"]'));
            await evening.p.focus('#addPin');
            const layoutOf = () => evening.p.evaluate(() => { const box = document.querySelector('.tile[data-code="100010"]').getBoundingClientRect(); return { cols: document.getElementById('cols').value, height: document.getElementById('height').value, gridCols: document.getElementById('main').style.getPropertyValue('--cols'), width: Math.round(box.width), tileHeight: Math.round(box.height), scale: document.getElementById('range').value, unit: document.getElementById('unit').value }; });
            const layoutBefore = await layoutOf();
            await evening.p.fill('#addPin', '100011'); await evening.p.press('#addPin', 'Enter');
            await evening.p.waitForSelector('.tile[data-code="100011"]'); await evening.p.waitForTimeout(300);
            assert.deepEqual(await layoutOf(), layoutBefore, '수동으로 추가해도 열 수 · 카드 크기 · 높이 · 축 설정은 그대로');
            assert.ok(await evening.p.$('.tile[data-code="100010"]'), '조건에 맞는 종목은 그대로 보인다');
            assert.equal(await evening.p.inputValue('#trend'), 'up');
            await evening.p.fill('#addPin', '없는종목'); await evening.p.press('#addPin', 'Enter');
            assert.match(await evening.p.locator('#toast').textContent(), /찾을 수 없는 종목/);
            await evening.p.click('.tile[data-code="100011"] .pin');
            await evening.p.waitForFunction(() => !document.querySelector('.tile[data-code="100011"]'));
            await evening.p.selectOption('#trend', 'all'); await evening.p.waitForTimeout(200);
            assert.equal(await evening.p.isVisible('#addPinBox'), false, '거르지 않으면 상자가 숨는다');
            await evening.p.selectOption('#trend', 'up'); await evening.p.waitForFunction(() => !!document.querySelector('.tile[data-code="100010"]') && !document.querySelector('.tile[data-code="100011"]'));
        }
        await evening.p.selectOption('#method', 'A');
        // 조건을 만족한 시점의 점(2026-12-12): 추세를 켜면 점이 찍히고(체결강도 · 프로그램 각각 최대 '번' 수), 전체로 돌리면 사라진다
        // PNG 저장 준비(2026-12-12): 보이지 않는 칸까지 모두 그리고 스크롤 포함 전체 크기를 돌려준다. 단추는 앱이 아니면 안내만 한다
        await evening.p.selectOption('#trend', 'all'); await evening.p.waitForTimeout(300);
        const capture = await evening.p.evaluate(() => { const size = window.multiTrackingPrepareCapture(); return { ...size, view: innerHeight, tiles: document.querySelectorAll('.tile').length, drawn: [...document.querySelectorAll('.tile canvas')].filter(canvas => canvas.width > 0).length }; });
        assert.ok(capture.height >= capture.view && capture.width > 0, 'PNG 크기: ' + JSON.stringify(capture));
        assert.equal(capture.drawn, capture.tiles, '보이지 않는 칸도 모두 그려 둔다');
        await evening.p.click('#png');
        assert.match(await evening.p.locator('#toast').textContent(), /창\(앱\)에서 됩니다/);
        await evening.p.selectOption('#trend', 'up'); await evening.p.waitForTimeout(300);
        // 과거 날짜(2027-01-02, '과거' 체크를 없앰): 오늘(직전 장) 하루만 볼 때는 마지막 값으로, 달력 · 더 불러오기로 과거 날을 볼 때는 그날 한 번이라도 조건을 만족한 종목만 보이고 그 시점에 점이 찍힌다
        const tileCodes = () => evening.p.evaluate(() => [...document.querySelectorAll('.tile')].map(tile => tile.dataset.code).sort());
        await evening.p.selectOption('#trend', 'up'); await evening.p.waitForTimeout(400);
        const strict = await tileCodes();
        assert.equal(await evening.p.locator('#anyDay').count(), 0, '과거 체크는 없다');
        assert.equal(await evening.p.isVisible('#dayBtn'), true, '달력 버튼이 보인다');
        assert.equal(await evening.p.evaluate(() => document.querySelector('#today').classList.contains('on')), true, '처음에는 당일');
        const dotsByTile = () => evening.p.evaluate(async () => {
            const seen = new Map(), arc = CanvasRenderingContext2D.prototype.arc;
            CanvasRenderingContext2D.prototype.arc = function (...args) { if (args[2] === 3) { const code = this.canvas.closest('.tile')?.dataset.code; seen.set(code, (seen.get(code) || 0) + 1); } return arc.apply(this, args); };
            document.querySelector('#unit').dispatchEvent(new Event('change'));
            await new Promise(done => setTimeout(done, 300));
            CanvasRenderingContext2D.prototype.arc = arc; return Object.fromEntries(seen);
        });
        await evening.p.fill('#dayPick', '2026-12-05'); await evening.p.waitForTimeout(400); // 저장된 자료가 없는 날(일요일)은 바꾸지 않는다
        assert.match(await evening.p.locator('#toast').textContent(), /저장된 자료가 없는 날/);
        assert.match(await evening.p.getAttribute('#main', 'data-state'), /당일 2026-12-08/);
        assert.deepEqual(await tileCodes(), strict, '없는 날을 골라도 목록이 그대로');
        await evening.p.fill('#dayPick', '2026-12-07');
        await evening.p.waitForFunction(() => /과거 2026-12-07/.test(document.getElementById('main').dataset.state));
        await evening.p.waitForTimeout(700);
        assert.equal(await evening.p.evaluate(() => document.querySelector('#today').classList.contains('on')), false, '과거 날짜를 보면 당일이 꺼진다');
        assert.match(await evening.p.textContent('#dayBtn'), /12\/07/, '고른 날이 그림 아래에 보인다');
        const pastCodes = await tileCodes(), pastDots = await dotsByTile();
        assert.ok(pastCodes.length > 0, '고른 날 조건을 만족한 종목이 보인다: ' + pastCodes);
        assert.ok(Object.keys(pastDots).length > 0 && Object.keys(pastDots).every(code => pastCodes.includes(code) && pastDots[code] > 0), '그려진 종목마다 그날 조건을 만족한 시점에 점이 찍힌다: ' + JSON.stringify(pastDots));
        assert.ok(pastCodes.some(code => !strict.includes(code)), '오늘 마지막 값으로는 빠지는 종목도 그날 한 번 만족했으면 보인다: 오늘 ' + strict.length + '개 / 그날 ' + pastCodes.length + '개');
        await evening.p.click('#more');
        await evening.p.waitForFunction(() => /2026-12-04 ~ 2026-12-07/.test(document.getElementById('main').dataset.state));
        await evening.p.waitForTimeout(700);
        assert.ok((await tileCodes()).length >= pastCodes.length, '더 불러오면 불러온 날 중 한 번이라도 만족한 종목이 보인다(줄지 않는다)');
        await evening.p.click('#today');
        await evening.p.waitForFunction(() => /당일 2026-12-08/.test(document.getElementById('main').dataset.state));
        await evening.p.waitForTimeout(700);
        assert.deepEqual(await tileCodes(), strict, '당일로 돌아오면 마지막 값으로 거른 종목만');
        assert.equal(await evening.p.evaluate(() => document.querySelector('#dayBtn .on')?.textContent || ''), '', '당일이면 날짜 표시가 없다');
        // 매일 저장 스크립트(2026-12-22): 추세를 켜 둔 화면도 저장 때는 '전체'로 그려 모든 종목이 나오고, 사용자의 서버 설정(추세)은 바뀌지 않는다
        {
            const posts = []; const onRequest = request => { if (request.method() === 'POST' && request.url().includes('/api/multi-tracking/settings')) posts.push(request.postData()); };
            evening.p.on('request', onRequest);
            await evening.p.selectOption('#trend', 'up'); await evening.p.waitForTimeout(400);
            const filtered = await tileCodes(); const sentBefore = posts.length;
            const shown = await evening.p.evaluate(() => window.multiTrackingShowAllTrend()); await evening.p.waitForTimeout(500);
            const all = await tileCodes();
            assert.equal(shown, 'all'); assert.equal(await evening.p.inputValue('#trend'), 'all');
            assert.ok(all.length > filtered.length && filtered.every(code => all.includes(code)), '저장용 전체: 추세로 걸러진 ' + filtered + ' → 전체 ' + all);
            assert.equal(posts.length, sentBefore, '저장용 전체는 서버 설정을 보내지 않는다: ' + posts.slice(sentBefore));
            assert.equal(await evening.p.evaluate(() => window.multiTrackingShowAllTrend()), 'all', '이미 전체면 그대로');
            assert.equal(await evening.p.evaluate(() => window.multiTrackingRestoreTrend()), 'up', '저장 뒤 원래 추세(상승)로 되돌린다'); await evening.p.waitForTimeout(400);
            assert.deepEqual(await tileCodes(), filtered, '되돌리면 걸러진 종목만 다시 보인다');
            assert.equal(await evening.p.evaluate(() => window.multiTrackingRestoreTrend()), 'up', '되돌릴 것이 없으면 그대로');
            evening.p.off('request', onRequest);
            await evening.p.selectOption('#trend', 'up'); await evening.p.waitForTimeout(400);
        }
        assert.deepEqual(await tileCodes(), strict, '끄면 원래대로');
        await evening.p.selectOption('#trend', 'all'); await evening.p.waitForTimeout(300);
        await evening.p.selectOption('#trend', 'up'); await evening.p.waitForTimeout(300);
        const countDots = () => evening.p.evaluate(async () => {
            const seen = new Set(), arc = CanvasRenderingContext2D.prototype.arc;
            CanvasRenderingContext2D.prototype.arc = function (...args) { if (args[2] === 3) seen.add(args[0].toFixed(1) + ',' + args[1].toFixed(1)); return arc.apply(this, args); };
            document.querySelector('#unit').dispatchEvent(new Event('change'));
            await new Promise(done => setTimeout(done, 300));
            CanvasRenderingContext2D.prototype.arc = arc; return [seen.size, document.querySelectorAll('.tile').length];
        });
        const [withDots, tilesShown] = await countDots();
        assert.ok(withDots > 6 * tilesShown, '지난 시점에 만족했던 점까지 모두 찍힌다(마지막 3봉만이면 카드당 최대 6개): ' + withDots + ' / 카드 ' + tilesShown);
        // 더 불러온 지난날에도 점을 찍는다(2026-12-12): 불러오면 점이 줄지 않고, 마지막 날이 아닌 날의 구간에도 찍힌다
        await evening.p.click('#more'); await evening.p.waitForTimeout(1500);
        const [afterMore] = await countDots();
        assert.ok(afterMore >= withDots, '더 불러와도 점이 사라지지 않는다: ' + afterMore + ' / ' + withDots);
        await evening.p.selectOption('#trend', 'all'); await evening.p.waitForTimeout(300);
        assert.equal((await countDots())[0], 0, '추세를 끄면 점이 없다');
        await evening.ctx.close();

        await context.close();

        // ---- 메인 화면 버튼: 관리자 · 일반 사용자 모두에게 보이고, 누르면 여는 토큰을 받는다(Windows)
        if (process.platform === 'win32') for (const cookie of ['admin', 'user']) {
            const main = await browser.newContext();
            await main.addCookies([{ name: 'sid', value: cookie, url: base }]);
            const p = await main.newPage();
            await p.goto(base + '/launch-test'); await p.waitForLoadState('networkidle');
            const button = p.locator('button[data-independent="multi-tracking"]');
            assert.equal(await button.isVisible(), true, cookie);
            const issued = p.waitForResponse(r => r.url().endsWith('/api/multi-tracking/window'));
            await button.click();
            assert.equal((await issued).status(), 200, cookie);
            await main.close();
        }
        assert.deepEqual(brokerCalls, [], '증권사를 부르지 않는다');
        assert.deepEqual(errors, []);
        console.log('multi-tracking-browser: 모든 확인 통과');
    } finally { await browser.close(); server.close(); kis.stop(); strength.stop(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exit(1); });
