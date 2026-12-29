'use strict';
// 순위 표 테마 칸 배경색(2026-12-29): 서버에 저장된 테마 색(멀티 트래킹 · 멀티 차트와 같은 값)으로 칸을 칠하고, 색이 없는 테마는 번호를 정해 서버에 더하며,
// 표가 다시 그려져도 칠해 둔다. 실제 theme-palette.js · theme-colors.js · style.css를 Chrome에서 확인한다.
const assert = require('node:assert/strict'), express = require('express'), path = require('node:path'), { chromium } = require('playwright');
const publicDir = path.join(__dirname, '..', '..', 'public');
(async () => {
    const stored = { '반도체': 1, '2차전지': 0 }, puts = [];
    const app = express(); app.use(express.json());
    app.get('/api/theme-colors', (req, res) => res.json({ success: true, colors: stored }));
    app.put('/api/theme-colors', (req, res) => { puts.push(req.body.colors); for (const [theme, index] of Object.entries(req.body.colors)) if (stored[theme] == null) stored[theme] = index; res.json({ success: true, colors: stored }); });
    app.get('/', (req, res) => res.send(`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css">
<body><table id="stockTable"><tbody id="body"></tbody></table><table id="watchlistTable"><tbody id="body2"></tbody></table>
<script src="/theme-palette.js"></script><script src="/theme-colors.js"></script></body>`));
    app.use(express.static(publicDir));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage(); const errors = [];
        page.on('pageerror', error => errors.push(error.message)); page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) errors.push(response.status() + ' ' + response.url()); });
        await page.goto(base + '/'); await page.waitForFunction(() => window.ThemeColors && window.ThemePalette);
        const hex = await page.evaluate(() => window.ThemePalette.PALETTE);
        const rgb = value => { const n = parseInt(value.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
        const row = (code, theme) => `<tr><td class="theme-cell${theme ? '' : ' theme-empty'}" data-theme-code="${code}" data-sort-value="${theme}">${theme || '＋'}</td><td>종목</td></tr>`;
        await page.evaluate(html => { document.getElementById('body').innerHTML = html.a; document.getElementById('body2').innerHTML = html.b; }, { a: row('000001', '반도체') + row('000002', '2차전지') + row('000003', ''), b: row('000004', '반도체') });
        const bg = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor);
        await page.waitForFunction(() => document.querySelector('#body td.theme-cell.themed'));
        assert.equal(await bg('#body tr:nth-child(1) td.theme-cell'), rgb(hex[1]), '저장된 색 번호 1(반도체)의 색');
        assert.equal(await bg('#body tr:nth-child(2) td.theme-cell'), rgb(hex[0]), '저장된 색 번호 0(2차전지)의 색');
        assert.equal(await bg('#body2 tr td.theme-cell'), rgb(hex[1]), '다른 표의 같은 테마도 같은 색');
        assert.equal(await page.locator('#body tr:nth-child(1)').evaluate(el => el.style.getPropertyValue('--tc')), hex[1], '깜박이는 행(.alert-new)이 쓰도록 행에도 같은 색을 둔다');
        assert.equal(await page.locator('#body tr:nth-child(3) td.theme-cell').evaluate(el => el.classList.contains('themed')), false, '테마가 없는 칸은 칠하지 않는다');
        assert.deepEqual(puts, [], '이미 색이 있으면 서버에 쓰지 않는다');
        // 새 테마: 번호를 정해 서버에 더하고(기존 색은 그대로), 표가 다시 그려져도 칠해 둔다
        await page.evaluate(html => { document.getElementById('body').innerHTML = html; }, row('000005', '신재생') + row('000006', '로봇') + row('000001', '반도체'));
        await page.waitForFunction(() => document.querySelectorAll('#body td.themed').length === 3);
        assert.equal(puts.length, 1); assert.deepEqual(Object.keys(puts[0]).sort(), ['로봇', '신재생']);
        assert.equal(stored['반도체'], 1, '이미 있는 테마의 색은 바꾸지 않는다');
        const colors = await page.locator('#body td.theme-cell').evaluateAll(list => list.map(el => getComputedStyle(el).backgroundColor));
        assert.equal(new Set(colors.slice(0, 2)).size, 2, '새 테마 둘은 서로 다른 색: ' + colors.join(' | '));
        // 칸 글자만 바뀌어도(테마를 고친 뒤) 새 테마 색으로
        await page.evaluate(() => { const cell = document.querySelector('#body td.theme-cell'); cell.dataset.sortValue = '반도체'; cell.textContent = '반도체'; });
        await page.waitForFunction(expected => getComputedStyle(document.querySelector('#body td.theme-cell')).backgroundColor === expected, rgb(hex[1]));
        assert.equal(await bg('#body tr:nth-child(1) td.theme-cell'), rgb(hex[1]));
        assert.deepEqual(errors, []);
        console.log('theme-colors-browser: 모든 확인 통과');
    } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
