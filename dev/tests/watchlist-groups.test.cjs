'use strict';
// 관심그룹(2026-12-23): 키움 ka01300 실제 응답({rtcd, nofi:[{gcod, name}]})의 그룹을 모두 이름으로 보인다.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { chromium } = require('playwright');
const source = fs.readFileSync('server.js', 'utf8').replace(/\r\n/g, '\n');
const app = fs.readFileSync('public/app.js', 'utf8').replace(/\r\n/g, '\n');
const nofi = [{ gcod: '094', name: '시장' }, { gcod: '038', name: '대장주' }, { gcod: '002', name: '기타' }];

test('서버: gcod · name을 grp_id · grp_nm으로 돌려준다', async () => {
    const from = source.indexOf("app.get('/api/watchlist_groups'");
    const code = source.slice(from, source.indexOf('\n});', from) + 4).replace("app.get('/api/watchlist_groups', ", 'const handler = ').replace(/\n\}\);$/, '\n};');
    const handler = new Function('process', 'getAccessToken', 'axios', 'console', 'rejectMainKiwoomToken', code + '\nreturn handler;')({ env: { KIWOOM_APPKEY: 'k', KIWOOM_SECRETKEY: 's' } }, async () => 't',
        { post: async () => ({ data: { rtcd: 'S', nofi } }) }, { log() {}, warn() {}, error() {} }, () => {});
    let out; await handler({ query: {} }, { status() { return this; }, json: v => { out = v; } });
    assert.deepEqual(out.groups, [{ grp_id: '094', grp_nm: '시장' }, { grp_id: '038', grp_nm: '대장주' }, { grp_id: '002', grp_nm: '기타' }]);
});

test('화면: 목록의 그룹을 이름으로 보이고, HTS에 없는 저장값(074)은 첫 그룹으로 바꾼다', async () => {
    const slice = (a, b) => { const i = app.indexOf(a); assert.ok(i >= 0, a); return app.slice(i, app.indexOf(b, i + a.length)); };
    const html = fs.readFileSync('public/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');
    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    try {
        const page = await browser.newPage();
        await page.route('http://t.test/**', r => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto('http://t.test/');
        await page.addScriptTag({ content: `window.fetch=async()=>({json:async()=>({success:true,groups:${JSON.stringify(nofi.map(g => ({ grp_id: g.gcod, grp_nm: g.name })))}})});
            ${slice('let watchlistGroups = [];', 'let watchlistCustom')}
            window.saveAppData=()=>{window.__saved=(window.__saved||0)+1;};
            ${slice('async function loadWatchlistGroups()', '/**\n * 관심종목 하락률 순위 데이터 로드')}
            window.run=async saved=>{localStorage.setItem('watchlist_selected_group',saved);await loadWatchlistGroups();return {options:[...document.getElementById('watchlistGroupSelect').options].map(o=>o.textContent),value:document.getElementById('watchlistGroupSelect').value,id:currentWatchlistGroupId()};};` });
        let r = await page.evaluate(() => run('074'));
        assert.deepEqual(r.options, ['시장', '대장주', '기타']); assert.equal(r.value, '094'); assert.equal(r.id, '094', 'HTS에 없는 074는 첫 그룹');
        r = await page.evaluate(() => run('038')); assert.equal(r.value, '038'); assert.equal(r.id, '038');
        r = await page.evaluate(() => run('대장주')); assert.equal(r.id, '038', '이름으로 저장돼 있어도 번호로 찾는다');
        // 서버 설정에서 목록에 없는 옛 값(074)이 복원돼도 '직접입력' 항목이 맨 뒤에 생기거나 선택되지 않는다(드롭다운을 열면 맨 뒤에 포커스가 가던 원인)
        await page.evaluate(() => { setWatchlistGroupSelection('074'); });
        r = await page.evaluate(() => ({ options: [...document.getElementById('watchlistGroupSelect').options].map(o => o.textContent), value: document.getElementById('watchlistGroupSelect').value }));
        assert.deepEqual(r.options, ['시장', '대장주', '기타']); assert.equal(r.value, '038');
        await page.evaluate(() => { setWatchlistGroupSelection('기타'); });
        assert.equal(await page.evaluate(() => document.getElementById('watchlistGroupSelect').value), '002', '목록에 있는 그룹은 그대로 복원');
        // 저장돼 있던 그룹이 목록에 없어 첫 그룹으로 바뀌면 서버 설정에도 반영한다
        await page.evaluate(() => run('074')); await page.waitForTimeout(50);
        assert.equal(await page.evaluate(() => window.__saved), 2, '074 → 첫 그룹으로 바뀔 때마다(처음 + 지금) 저장');
    } finally { await browser.close(); }
});
