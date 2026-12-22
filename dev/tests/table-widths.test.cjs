'use strict';
// 순위 표 열 너비 조절(2026-12-23): 끌어서 바꾸고, 서버 설정 파일에 저장하고, 다시 열면 같은 너비로 복원한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { chromium } = require('playwright');
const serverSource = fs.readFileSync('server.js', 'utf8');

test('서버: 표별 열 너비를 설정 파일 하나에 저장 · 해제 · 잘못된 값 거부 · 재시작 뒤 유지', () => {
    const from = serverSource.indexOf('const TABLE_SORT_IDS'), code = serverSource.slice(from, serverSource.indexOf("app.get('/api/stock-themes'", from));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'table-widths-')), SETTINGS_FILE = path.join(dir, 'user_settings.json');
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ memoHtml: '<p>메모</p>', tableSort: { stockTable: { key: 'x', direction: 1 } } }));
    const build = () => {
        const routes = {};
        const app = { get: (url, fn) => { routes['GET ' + url] = fn; }, put: (url, fn) => { routes['PUT ' + url] = fn; }, post: (url, fn) => { routes['POST ' + url] = fn; } };
        const writeJsonAtomically = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
        new Function('app', 'fs', 'SETTINGS_FILE', 'writeJsonAtomically', 'stockThemes', code)(app, fs, SETTINGS_FILE, writeJsonAtomically, { replaceAll: () => 0 });
        return (key, body) => { const out = { code: 200 }; const res = { set() { return this; }, status(c) { out.code = c; return this; }, json(v) { out.body = v; return this; } }; routes[key]({ body }, res); return out; };
    };
    const nine = [5, 5, 12, 16, 10, 8, 12, 9, 23];
    let call = build();
    assert.deepEqual(call('GET /api/table-widths').body.data, {});
    assert.equal(call('PUT /api/table-widths', { id: 'transactionTable', widths: nine }).code, 200);
    assert.equal(call('PUT /api/table-widths', { id: 'evil', widths: nine }).code, 400);
    assert.equal(call('PUT /api/table-widths', { id: 'stockTable', widths: [50, 20] }).code, 400, '합이 100이 아니면 거부');
    assert.equal(call('PUT /api/table-widths', { id: 'stockTable', widths: [99, 1] }).code, 400, '너무 좁은 열 거부');
    call = build();
    assert.deepEqual(call('GET /api/table-widths').body.data, { transactionTable: nine });
    assert.equal(call('PUT /api/table-widths', { id: 'transactionTable', widths: null }).code, 200);
    assert.deepEqual(call('GET /api/table-widths').body.data, {});
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    assert.equal(saved.memoHtml, '<p>메모</p>'); assert.deepEqual(saved.tableSort, { stockTable: { key: 'x', direction: 1 } }, '다른 키는 그대로');
    assert.equal(fs.readdirSync(dir).length, 1, '다른 파일을 만들지 않는다');
    // 백업 복원도 같은 키를 바꾼다.
    assert.equal(call('POST /api/settings/restore-server-keys', { tableWidths: { transactionTable: nine, stockTable: [1, 99] } }).body.success, true);
    assert.deepEqual(call('GET /api/table-widths').body.data, { transactionTable: nine });
});

test('화면: 경계를 끌어 열 너비가 바뀌고(머리글 · 본문 같이), 저장하고, 새로 열면 복원하며, 두 번 누르면 기본값', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
        const store = { data: {}, puts: [] };
        const open = async () => {
            const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } }), errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.route('http://market-page.test/**', async route => {
                const url = route.request().url();
                if (url.endsWith('/api/table-widths')) {
                    if (route.request().method() === 'PUT') { const body = JSON.parse(route.request().postData()); store.puts.push(body); if (body.widths) store.data[body.id] = body.widths; else delete store.data[body.id]; return route.fulfill({ contentType: 'application/json', body: '{"success":true}' }); }
                    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: store.data }) });
                }
                return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
            });
            await page.goto('http://market-page.test/');
            await page.addStyleTag({ content: fs.readFileSync('public/style.css', 'utf8') + '#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}' });
            await page.evaluate(() => { document.getElementById('transactionTable').tBodies[0].innerHTML = '<tr>' + Array.from({ length: 10 }, (_, i) => `<td>${i}</td>`).join('') + '</tr>'; });
            await page.addScriptTag({ content: fs.readFileSync('public/rank-table-sort.js', 'utf8') });
            await page.addScriptTag({ content: fs.readFileSync('public/table-col-resize.js', 'utf8') });
            await page.waitForFunction(() => document.querySelectorAll('#transactionTable .col-resize-handle').length === 9);
            return { page, errors };
        };
        const widths = page => page.evaluate(() => ({ th: [...document.querySelectorAll('#transactionTable thead th')].map(x => x.getBoundingClientRect().width), td: [...document.querySelectorAll('#transactionTable tbody td')].map(x => x.getBoundingClientRect().width), total: document.querySelector('#transactionTable thead').getBoundingClientRect().width }));
        let { page, errors } = await open();
        const before = await widths(page);
        const handle = page.locator('#transactionTable .col-resize-handle').nth(3); // 종목명 | 등락률 경계
        const box = await handle.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down(); await page.mouse.move(box.x + 33, box.y + 5, { steps: 6 }); await page.mouse.up();
        const after = await widths(page);
        assert.ok(after.th[3] - before.th[3] > 20, '끈 열이 넓어진다');
        assert.ok(before.th[4] - after.th[4] > 20, '오른쪽 열이 그만큼 좁아진다');
        assert.ok(Math.abs(after.total - before.total) < 1, '표 전체 폭은 그대로');
        for (let i = 0; i < 10; i++) assert.ok(Math.abs(after.th[i] - after.td[i]) < 1.5, `머리글과 본문 ${i + 1}열 너비가 같다`);
        assert.equal(store.puts.length, 1); assert.equal(store.puts[0].id, 'transactionTable');
        assert.ok(Math.abs(store.puts[0].widths.reduce((a, b) => a + b, 0) - 100) < 0.5);
        // 끌다가 정렬이 눌리지 않았다
        assert.equal(await page.locator('#transactionTable thead th [aria-sort], #transactionTable thead th[aria-sort="descending"]').count(), 0);
        // 새로고침(새 페이지)에서도 서버에 저장된 너비로 복원된다.
        await page.close();
        ({ page, errors } = await open());
        await page.waitForFunction(() => document.querySelector('#transactionTable thead th:nth-child(4)').getBoundingClientRect().width > 0);
        const restored = await widths(page);
        await page.waitForTimeout(300);
        const restored2 = await widths(page);
        assert.ok(Math.abs(restored2.th[3] - after.th[3]) < 1.5 && Math.abs(restored2.th[4] - after.th[4]) < 1.5, `복원된 너비 ${restored2.th[3]} / ${after.th[3]}`);
        // 새 데이터 줄이 들어와도(갱신) 같은 너비
        await page.evaluate(() => { document.getElementById('transactionTable').tBodies[0].innerHTML = '<tr>' + Array.from({ length: 10 }, (_, i) => `<td>${i}</td>`).join('') + '</tr>'; });
        const refreshed = await widths(page);
        assert.ok(Math.abs(refreshed.td[3] - after.th[3]) < 1.5, '갱신 뒤에도 유지');
        // 안내 줄(colspan)은 영향을 받지 않는다.
        await page.evaluate(() => { document.getElementById('transactionTable').tBodies[0].innerHTML = '<tr><td colspan="10">데이터가 없습니다.</td></tr>'; });
        assert.ok((await widths(page)).td[0] > restored2.total * 0.9, '메시지 줄은 전체 폭');
        // 두 번 누르면 기본 너비
        await page.evaluate(() => { document.getElementById('transactionTable').tBodies[0].innerHTML = '<tr>' + Array.from({ length: 10 }, (_, i) => `<td>${i}</td>`).join('') + '</tr>'; });
        await page.locator('#transactionTable .col-resize-handle').nth(3).dblclick();
        const reset = await widths(page);
        assert.ok(Math.abs(reset.th[3] - before.th[3]) < 1.5, '기본 너비로 돌아온다');
        assert.deepEqual(store.data, {}, '서버 저장값도 지워진다');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
