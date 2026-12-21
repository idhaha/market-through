// 독립창 시장경보(2026-12-12): 창 배경 깜박임 · 누르면 확인 · 팝업 요청 · 해제 뒤 색 유지 · 글자 띠 없음
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { createMarketAlerts } = require('../../market-alert-service');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const context = await browser.newContext();
        let clock = Date.parse('2026-12-14T10:00:00+09:00');
        const service = createMarketAlerts({ now: () => clock });
        const emit = (status, market = '1') => service.receive(JSON.stringify({ header: { tr_cd: 'JIF' }, body: { jangubun: market, jstatus: status } }));
        const seen = []; // 서버가 받은 요청: [머리글 토큰, 경로, 메서드]
        await context.route('http://window.test/**', async route => {
            const url = new URL(route.request().url()), request = route.request();
            if (url.pathname.startsWith('/api/market-alerts')) {
                seen.push([request.headers()['x-mt-token'] || '', url.pathname, request.method()]);
                if (request.headers()['x-mt-token'] !== 'tok') return route.fulfill({ status: 401, json: {} });
                return route.fulfill({ json: request.method() === 'POST' ? service.acknowledge('owner', request.postDataJSON().ids) : service.snapshot('owner') });
            }
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><button id="b">버튼</button><div id="area" style="height:600px;background:#fff">본문</div></body></html>' });
            const file = 'public' + url.pathname;
            if (fs.existsSync(file)) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(file, 'utf8') });
            return route.fulfill({ status: 404, body: '' });
        });
        const page = await context.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
        await page.addInitScript(() => { window.__posts = []; window.chrome = { webview: { postMessage: m => window.__posts.push(m) } }; });
        await page.goto('http://window.test/');
        await page.addScriptTag({ url: '/market-alert-data.js' }); await page.addScriptTag({ url: '/market-alert-window.js' });
        await page.evaluate(() => { window.__token = ''; window.MarketAlertWindow.start({ headers: () => window.__token ? { 'X-MT-Token': window.__token } : null }); });
        const color = () => page.evaluate(() => [document.documentElement.dataset.alertColor || null, document.documentElement.dataset.alertUnread || null, getComputedStyle(document.getElementById('marketAlertTint')).display]);
        // 연결 전(토큰 없음)에는 요청도 없고 색도 없다
        await page.waitForTimeout(1300);
        assert.equal(seen.length, 0, '토큰이 없으면 서버에 묻지 않는다');
        assert.deepEqual(await color(), [null, null, 'none']);
        await page.evaluate(() => { window.__token = 'tok'; });
        // 서킷브레이커 1단계: 빨강, 안 읽음, 깜박임, 팝업 요청 한 번
        emit('61');
        await page.waitForFunction(() => document.documentElement.dataset.alertColor === 'red', null, { timeout: 5000 });
        assert.deepEqual(await color(), ['red', 'true', 'block']);
        assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('marketAlertTint')).animationName), 'marketAlertWindowBlink');
        assert.equal(await page.evaluate(() => document.getElementById('marketAlertTint').style.pointerEvents || getComputedStyle(document.getElementById('marketAlertTint')).pointerEvents), 'none', '덮개가 클릭을 막지 않는다');
        assert.equal(await page.evaluate(() => document.body.innerText.includes('서킷')), false, '경보 글자 띠 · 해제 메시지를 두지 않는다');
        await page.waitForTimeout(1300);
        const posts = await page.evaluate(() => window.__posts);
        assert.equal(posts.filter(m => m.startsWith('alert-popup:')).length, 1, '팝업은 새 경보마다 한 번');
        const popup = JSON.parse(posts.find(m => m.startsWith('alert-popup:')).slice(12));
        assert.deepEqual([popup.color, popup.title], ['red', '코스피 서킷브레이커 1단계']);
        assert.match(popup.condition, /8% 이상 하락/); assert.match(popup.action, /20분간 매매 중단/); assert.ok(popup.until > 0);
        // 깜박이는 동안은 단추를 눌러도 확인만 되고 단추의 원래 동작은 일어나지 않는다. 확인 뒤에는 원래대로 동작한다
        await page.evaluate(() => { window.__clicked = 0; document.getElementById('b').addEventListener('click', () => window.__clicked++); });
        await page.click('#b');
        assert.equal(await page.evaluate(() => window.__clicked), 0, '확인하는 클릭은 단추의 원래 동작을 막는다');
        await page.waitForFunction(() => document.documentElement.dataset.alertUnread === 'false', null, { timeout: 5000 });
        assert.equal(service.snapshot('owner').events[0].acknowledged, true, '메인 창에서 누른 것과 같이 서버에 확인');
        assert.ok(seen.some(r => r[0] === 'tok' && r[1] === '/api/market-alerts/acknowledge' && r[2] === 'POST'));
        assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('marketAlertTint')).animationName), 'none');
        assert.deepEqual(await color(), ['red', 'false', 'block'], '확인 뒤에도 같은 색 유지');
        await page.click('#b');
        assert.equal(await page.evaluate(() => window.__clicked), 1, '확인 뒤에는 단추가 원래대로 동작');
        assert.ok((await page.evaluate(() => window.__posts)).includes('alert-popup-close'), '확인하면 팝업을 닫는다');
        // 해제(재개)가 와도 메인이 색을 거둘 때까지 색 유지
        clock += 20 * 60000; emit('62');
        await page.waitForTimeout(1500);
        assert.equal((await color())[0], 'red', '해제 뒤에도 색 유지');
        assert.equal(await page.evaluate(() => window.__posts.filter(m => m.startsWith('alert-popup:')).length), 1, '해제로 팝업이 다시 뜨지 않는다');
        // 다른 경보(코스닥 사이드카 매도)는 파랑, 새 팝업
        emit('64', '2');
        await page.waitForFunction(() => window.__posts.filter(m => m.startsWith('alert-popup:')).length === 2, null, { timeout: 5000 });
        assert.equal(JSON.parse((await page.evaluate(() => window.__posts)).filter(m => m.startsWith('alert-popup:'))[1].slice(12)).title.startsWith('코스닥 사이드카'), true);
        // 앱의 팝업을 눌러도 같은 확인(acknowledgeAll)
        await page.evaluate(() => window.MarketAlertWindow.acknowledgeAll());
        await page.waitForFunction(() => document.documentElement.dataset.alertUnread === 'false', null, { timeout: 5000 });
        // 장 종료(세션 종료)로 경보가 없어지면 색도 없다
        emit('41'); emit('41', '2');
        await page.waitForFunction(() => !document.documentElement.dataset.alertColor, null, { timeout: 5000 });
        // 메인 화면(브라우저): 독립창 앱이 없어도 화면에 큰 팝업, 누르면 확인
        emit('61');
        const mainPage = await context.newPage(); mainPage.on('pageerror', e => errors.push(e.message));
        // 화면 시계를 시험 날짜에 맞춘다(실제 날짜가 지나면 해제 카운트다운이 만료돼 실패했다, 2026-12-21)
        await mainPage.addInitScript(start => { const real = Date.now.bind(Date), base = real(); Date.now = () => start + real() - base; }, clock);
        await mainPage.goto('http://window.test/');
        await mainPage.addScriptTag({ url: '/market-alert-data.js' }); await mainPage.addScriptTag({ url: '/market-alert-window.js' });
        await mainPage.evaluate(() => {
            window.MarketAlertWindow.startMain({ acknowledge: async ids => { await fetch('/api/market-alerts/acknowledge', { method: 'POST', headers: { 'X-MT-Token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }); } });
            setInterval(async () => window.MarketAlertWindow.feed(await (await fetch('/api/market-alerts', { headers: { 'X-MT-Token': 'tok' } })).json()), 300);
        });
        await mainPage.waitForSelector('#marketAlertPopup', { timeout: 5000 });
        assert.match(await mainPage.locator('#marketAlertPopup').innerText(), /코스피 서킷브레이커 1단계[\s\S]*해제까지\(/);
        await mainPage.evaluate(() => { window.__c = 0; const b = document.createElement('button'); b.id = 'mb'; b.style.cssText = 'position:fixed;left:0;top:0;z-index:1'; b.textContent = 'x'; b.addEventListener('click', () => window.__c++); document.body.append(b); });
        await mainPage.locator('#mb').click({ force: true });
        assert.equal(await mainPage.evaluate(() => window.__c), 0, '메인도 확인하는 클릭은 원래 동작을 막는다');
        await mainPage.waitForSelector('#marketAlertPopup', { state: 'detached', timeout: 5000 });
        assert.equal(service.snapshot('owner').events.at(-1).acknowledged, true);
        await mainPage.locator('#mb').click(); assert.equal(await mainPage.evaluate(() => window.__c), 1, '확인 뒤 메인도 원래대로');
        assert.deepEqual(errors, []);
        console.log('PASS window background blink, click-to-acknowledge via window token, popup request once per alert, color kept after release, no text strip');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
