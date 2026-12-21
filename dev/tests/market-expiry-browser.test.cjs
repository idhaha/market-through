// 만기일 알림(2026-12-21): 초록(옵션) · 보라(트리플 위칭) 깜박임, 큰 팝업, 눌러 확인하면 모든 창이 연한 색, 시장경보가 겹치면 그 색 우선
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { createMarketAlerts } = require('../../market-alert-service');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        for (const [date, color, title] of [['2027-01-14', 'green', '오늘은 옵션 만기일'], ['2027-03-11', 'violet', '오늘은 트리플 위칭 데이']]) {
            const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
            const service = createMarketAlerts({ now: () => Date.parse(date + 'T09:00:00+09:00'), openDate: () => null });
            await context.route('http://window.test/**', async route => {
                const url = new URL(route.request().url()), request = route.request();
                if (url.pathname.startsWith('/api/market-alerts')) return route.fulfill({ json: request.method() === 'POST' ? service.acknowledge('owner', request.postDataJSON().ids) : service.snapshot('owner') });
                if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:700px">본문</body></html>' });
                const file = 'public' + url.pathname;
                if (fs.existsSync(file)) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(file, 'utf8') });
                return route.fulfill({ status: 404, body: '' });
            });
            const errors = [];
            const open = async (init) => {
                const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
                await page.addInitScript(() => { window.__posts = []; window.chrome = { webview: { postMessage: m => window.__posts.push(m) } }; });
                await page.goto('http://window.test/');
                await page.addScriptTag({ url: '/market-alert-data.js' }); await page.addScriptTag({ url: '/market-alert-window.js' });
                await page.evaluate(init);
                return page;
            };
            const state = page => page.evaluate(() => [document.documentElement.dataset.alertColor, document.documentElement.dataset.alertUnread, getComputedStyle(document.getElementById('marketAlertTint')).animationName]);
            // 독립창 두 개: 색 · 깜박임 · 앱 팝업 요청
            const start = () => window.MarketAlertWindow.start({ headers: () => ({}) });
            const first = await open(start), second = await open(start);
            for (const page of [first, second]) {
                await page.waitForFunction(() => document.documentElement.dataset.alertColor, null, { timeout: 5000 });
                assert.deepEqual(await state(page), [color, 'true', 'marketAlertWindowBlink']);
            }
            const popup = JSON.parse((await first.evaluate(() => window.__posts)).find(m => m.startsWith('alert-popup:')).slice(12));
            assert.deepEqual([popup.color, popup.title, popup.header, popup.until], [color, title, '⚠ 만기일 알림 · ' + date, 0]);
            // 메인 화면: 큰 글자 팝업
            const main = await open(() => {
                window.MarketAlertWindow.startMain({ acknowledge: async ids => { await fetch('/api/market-alerts/acknowledge', { method: 'POST', body: JSON.stringify({ ids }) }); } });
                setInterval(async () => window.MarketAlertWindow.feed(await (await fetch('/api/market-alerts')).json()), 300);
            });
            await main.waitForSelector('#marketAlertPopup', { timeout: 5000 });
            assert.match(await main.locator('#marketAlertPopup').innerText(), new RegExp('만기일 알림[\\s\\S]*' + title));
            fs.mkdirSync('outputs', { recursive: true });
            await main.screenshot({ path: `outputs/expiry-popup-${color}.png` });
            await main.mouse.click(20, 20);
            await main.waitForSelector('#marketAlertPopup', { state: 'detached', timeout: 5000 });
            for (const page of [first, second, main]) {
                await page.waitForFunction(() => document.documentElement.dataset.alertUnread === 'false', null, { timeout: 5000 });
                assert.deepEqual(await state(page), [color, 'false', 'none'], '확인 뒤 모든 창이 같은 연한 색');
            }
            assert.ok((await first.evaluate(() => window.__posts)).includes('alert-popup-close'));
            await main.screenshot({ path: `outputs/expiry-confirmed-${color}.png` });
            // 새로고침해도 확인 상태 유지(팝업 다시 안 뜸)
            const again = await open(start);
            await again.waitForFunction(() => document.documentElement.dataset.alertColor, null, { timeout: 5000 });
            assert.deepEqual(await state(again), [color, 'false', 'none']);
            assert.equal((await again.evaluate(() => window.__posts)).some(m => m.startsWith('alert-popup:')), false);
            // 만기일에 매도 사이드카: 파랑으로 깜박이고, 장 종료 뒤 만기일 색으로 돌아온다
            const emit = status => service.receive(JSON.stringify({ header: { tr_cd: 'JIF' }, body: { jangubun: '1', jstatus: status } }));
            emit('64');
            await first.waitForFunction(() => document.documentElement.dataset.alertColor === 'blue', null, { timeout: 5000 });
            assert.deepEqual(await state(first), ['blue', 'true', 'marketAlertWindowBlink']);
            emit('41');
            await first.waitForFunction(c => document.documentElement.dataset.alertColor === c, color, { timeout: 5000 });
            assert.deepEqual(await state(first), [color, 'false', 'none']);
            assert.deepEqual(errors, []);
            await context.close();
        }
        console.log('PASS expiry blink colors, large popup, acknowledge across windows, kept after reload, market alert takes priority');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
