'use strict';
// 순위표 정렬 저장(2026-12-22): 서버 API(/api/table-sort)와 화면의 저장 · 복원 · 독립창 중계.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { chromium } = require('playwright');
const serverSource = fs.readFileSync('server.js', 'utf8');

test('서버: 표별로 저장 · 해제 · 잘못된 값 거부 · 재시작 뒤에도 유지', () => {
    const from = serverSource.indexOf('const TABLE_SORT_IDS'), code = serverSource.slice(from, serverSource.indexOf('// 종목 테마(2026-12-22)', from));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'table-sort-')), SETTINGS_FILE = path.join(dir, 'user_settings.json');
    // 기억할 설정은 기존 설정 파일 하나에 둔다: 다른 키(메모 등)는 그대로 남아야 한다.
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ memoHtml: '<p>메모</p>', rankInterval: '2' }));
    const build = () => {
        const routes = {};
        const app = { get: (url, fn) => { routes['GET ' + url] = fn; }, put: (url, fn) => { routes['PUT ' + url] = fn; } };
        const writeJsonAtomically = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
        new Function('app', 'fs', 'SETTINGS_FILE', 'writeJsonAtomically', code)(app, fs, SETTINGS_FILE, writeJsonAtomically);
        const call = (key, body) => { const out = { code: 200 }; const res = { set() { return this; }, status(c) { out.code = c; return this; }, json(v) { out.body = v; return this; } }; routes[key]({ body }, res); return out; };
        return call;
    };
    let call = build();
    assert.deepEqual(call('GET /api/table-sort').body.data, {});
    assert.equal(call('PUT /api/table-sort', { id: 'transactionTable', state: { key: '등락률', direction: -1 } }).code, 200);
    assert.equal(call('PUT /api/table-sort', { id: 'stockTable', state: { key: '거래대금(백만)', direction: 1 } }).code, 200);
    assert.equal(call('PUT /api/table-sort', { id: 'evil', state: { key: 'x', direction: 1 } }).code, 400);
    assert.equal(call('PUT /api/table-sort', { id: 'stockTable', state: { key: 'x', direction: 7 } }).code, 400);
    call = build(); // 서버를 껐다 켠 것과 같다: 파일에서 다시 읽는다
    assert.deepEqual(call('GET /api/table-sort').body.data, { transactionTable: { key: '등락률', direction: -1 }, stockTable: { key: '거래대금(백만)', direction: 1 } });
    assert.equal(call('PUT /api/table-sort', { id: 'transactionTable', state: null }).code, 200);
    assert.deepEqual(Object.keys(call('GET /api/table-sort').body.data), ['stockTable']);
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    assert.equal(saved.memoHtml, '<p>메모</p>'); assert.equal(saved.rankInterval, '2'); assert.deepEqual(Object.keys(fs.readdirSync(dir)).length, 1, '다른 파일을 만들지 않는다');
});

const head = ['순위', '시장', '종목명', '등락률', '체결강도', '프로그램(백만)', '쏠림율', '거래대금(백만)'];
async function open(browser, { saved, independent = false }) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } }), puts = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('http://market-page.test/**', async route => {
        const url = route.request().url();
        if (url.includes('/api/table-sort')) {
            if (route.request().method() === 'PUT') { puts.push(JSON.parse(route.request().postData())); return route.fulfill({ contentType: 'application/json', body: '{"success":true}' }); }
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: saved }) });
        }
        route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body class="' + (independent ? 'rank-independent' : '') + '"><table id="transactionTable"><thead><tr>' + head.map(h => `<th>${h}</th>`).join('') + '</tr></thead><tbody></tbody></table></body>' });
    });
    await page.goto('http://market-page.test/');
    const rows = [['1', 'K', '가', '+1.00%', '90', '+5', '1%', '100'], ['2', 'K', '나', '+3.00%', '95', '-9', '2%', '300'], ['3', 'K', '다', '+2.00%', '99', '+7', '3%', '200']];
    await page.evaluate(rows => { document.querySelector('tbody').innerHTML = rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join(''); }, rows);
    await page.addScriptTag({ content: fs.readFileSync('public/rank-table-sort.js', 'utf8') });
    return { page, puts, errors, names: () => page.locator('tbody tr td:nth-child(3)').allTextContents() };
}

test('화면: 저장된 정렬을 열 때 복원 · 클릭하면 저장 · 사라진 칸은 버림', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        let t = await open(browser, { saved: { transactionTable: { key: '프로그램(백만)', direction: -1 } } });
        await t.page.waitForFunction(() => document.querySelector('tbody td:nth-child(3)').textContent === '다');
        assert.deepEqual(await t.names(), ['다', '가', '나'], '프로그램 순매수 내림차순으로 복원');
        assert.deepEqual(t.puts, [], '복원만으로는 저장하지 않는다');
        await t.page.locator('thead').getByRole('button', { name: '등락률', exact: true }).click();
        assert.deepEqual(await t.names(), ['나', '다', '가']);
        await t.page.locator('thead').getByRole('button', { name: '등락률', exact: true }).click();
        await t.page.locator('thead').getByRole('button', { name: '등락률', exact: true }).click();
        assert.deepEqual(t.puts.map(p => p.state), [{ key: '등락률', direction: -1 }, { key: '등락률', direction: 1 }, null], '내림 · 오름 · 해제가 차례로 저장');
        assert.ok(t.puts.every(p => p.id === 'transactionTable'));
        assert.deepEqual(t.errors, []);
        t = await open(browser, { saved: { transactionTable: { key: '없어진칸', direction: -1 } } });
        await t.page.waitForTimeout(300);
        assert.deepEqual(await t.names(), ['가', '나', '다'], '없는 칸이면 원래 순서');
        t = await open(browser, { saved: {} });
        await t.page.locator('thead').getByRole('button', { name: '쏠림율', exact: true }).click();
        await t.page.waitForTimeout(100);
        assert.equal(t.puts.length, 1);
    } finally { await browser.close(); }
});

test('독립창: 서버를 직접 부르지 않고, 받은 정렬은 한 번만 적용 · 바꾸면 메인에 알린다', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const t = await open(browser, { saved: { transactionTable: { key: '등락률', direction: -1 } }, independent: true });
        await t.page.waitForTimeout(300);
        assert.deepEqual(await t.names(), ['가', '나', '다'], '서버 저장값을 직접 읽지 않는다');
        const events = await t.page.evaluate(() => { window.__e = []; document.addEventListener('rank-table-sort-change', e => window.__e.push(e.detail)); window.RankTableSort.seed('transactionTable', { key: '등락률', direction: -1 }); return 0; });
        assert.deepEqual(await t.names(), ['나', '다', '가'], '메인이 알려 준 정렬을 적용');
        await t.page.locator('thead').getByRole('button', { name: '거래대금(백만)', exact: true }).click();
        assert.deepEqual(await t.page.evaluate(() => window.__e), [{ id: 'transactionTable', state: { key: '거래대금(백만)', direction: -1 } }]);
        await t.page.evaluate(() => window.RankTableSort.seed('transactionTable', { key: '등락률', direction: 1 }));
        assert.deepEqual(await t.names(), ['나', '다', '가'], '사용자가 이미 고른 뒤에는 받은 값으로 덮지 않는다');
        assert.deepEqual(t.puts, [], '독립창은 PUT하지 않는다');
        // 메인 화면이 독립창의 변경을 받으면 적용하고 저장한다
        const main = await open(browser, { saved: {} });
        await main.page.evaluate(() => window.RankTableSort.remote('transactionTable', { key: '쏠림율', direction: -1 }));
        assert.deepEqual(await main.names(), ['다', '나', '가']);
        await main.page.waitForTimeout(100);
        assert.deepEqual(main.puts, [{ id: 'transactionTable', state: { key: '쏠림율', direction: -1 } }]);
        assert.deepEqual(await main.page.evaluate(() => window.RankTableSort.get('transactionTable')), { key: '쏠림율', direction: -1 });
    } finally { await browser.close(); }
});
