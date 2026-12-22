'use strict';
// 종목 테마 저장(2026-12-22): 기존 설정 파일 한 곳(stockThemes 키) · 수급 종목 추가 창과 같은 값 · 예전 watchlist.json의 테마 이전.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createStockThemes, normalize, primaryOf } = require('../../stock-themes');
const { createSupplyStore } = require('../../supply-store');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'themes-'));

test('테마 글자 정리: 쉼표 · 공백 · 중복, 대표는 맨 앞', () => {
    assert.equal(normalize(' 2차전지 ,반도체,2차전지，  AI  로봇'), '2차전지, 반도체, AI 로봇');
    assert.equal(primaryOf('로봇, 반도체'), '로봇');
    assert.equal(primaryOf(''), '');
});

test('설정 파일의 stockThemes 키에만 저장하고 다른 설정과 다른 파일은 건드리지 않는다', () => {
    const dir = tmp(), file = path.join(dir, 'user_settings.json');
    fs.writeFileSync(file, JSON.stringify({ memoHtml: '<p>m</p>', tableSort: { stockTable: { key: '등락률', direction: -1 } } }));
    const themes = createStockThemes({ file: () => file });
    assert.deepEqual(themes.set({ '005930': '반도체, AI', '000660': '반도체' }).sort(), ['000660', '005930']);
    assert.deepEqual(themes.set({ '005930': '반도체,  AI' }), [], '같은 값이면 쓰지 않는다');
    assert.equal(themes.get('005930'), '반도체, AI');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.memoHtml, '<p>m</p>'); assert.equal(saved.tableSort.stockTable.key, '등락률');
    assert.deepEqual(saved.stockThemes, { '005930': '반도체, AI', '000660': '반도체' });
    assert.deepEqual(fs.readdirSync(dir), ['user_settings.json'], '다른 파일을 만들지 않는다');
    themes.set({ '000660': '' }); assert.equal(themes.get('000660'), '', '빈 글자는 지운다');
    assert.throws(() => themes.set({ '12': 'x' }), /올바르지/); assert.throws(() => themes.set({ '005930': 'a'.repeat(61) }), /60자/);
    // 파일이 바뀌면 캐시를 쓰지 않는다
    fs.writeFileSync(file, JSON.stringify({ stockThemes: { '035420': '플랫폼' } })); assert.equal(themes.get('035420'), '플랫폼');
    const items = themes.attach([{ stk_cd: '035420' }, { stk_cd: '005930', theme: '옛값' }], item => item.stk_cd);
    assert.deepEqual(items.map(item => item.theme), ['플랫폼', undefined]);
});

test('수급 종목 추가 창(supply-store): 테마를 같은 저장소로 읽고 쓰고, 예전 테마는 한 번 옮긴다', () => {
    const dir = tmp(), file = path.join(dir, 'user_settings.json'), supply = path.join(dir, 'supply');
    fs.mkdirSync(supply);
    fs.writeFileSync(path.join(supply, 'watchlist.json'), JSON.stringify({ revision: 3,
        stocks: [{ code: '005930', name: '삼성전자', theme: '반도체', added_at: 1, keep: false }, { code: '000660', name: 'SK하이닉스', theme: '', added_at: 2, keep: false }],
        archive: [{ code: '035420', name: 'NAVER', theme: '플랫폼', added_at: 1 }] }));
    const themes = createStockThemes({ file: () => file });
    const store = createSupplyStore({ directory: supply, themes });
    const config = store.config();
    assert.equal(config.stocks[0].theme, '반도체'); assert.equal(config.archive[0].theme, '플랫폼');
    assert.equal(themes.get('005930'), '반도체', '설정 파일로 옮겼다');
    assert.ok(!/"theme"/.test(fs.readFileSync(path.join(supply, 'watchlist.json'), 'utf8')), '예전 파일에는 테마를 남기지 않는다');
    // 순위 표에서 바꾸면 종목 추가 창의 목록에도 보인다
    themes.set({ '000660': '반도체, HBM' });
    assert.equal(store.config().stocks[1].theme, '반도체, HBM');
    // 종목 추가 창에서 바꾸면 순위 표 저장소에 들어간다
    const next = store.configure([{ code: '005930', name: '삼성전자', theme: 'AI, 반도체' }, { code: '000660', name: 'SK하이닉스' }], 3);
    assert.equal(themes.get('005930'), 'AI, 반도체'); assert.equal(next.stocks[0].theme, 'AI, 반도체');
    assert.equal(next.stocks[1].theme, '반도체, HBM', '넘기지 않은 종목의 테마는 그대로');
    assert.ok(!/"theme"/.test(fs.readFileSync(path.join(supply, 'watchlist.json'), 'utf8')));
    // 목록에서 뺐다가 다시 넣어도 테마가 남는다
    store.configure([{ code: '000660', name: 'SK하이닉스' }], next.revision);
    assert.equal(themes.get('005930'), 'AI, 반도체');
});

test('서버: 일반 설정 저장이 stockThemes · tableSort를 지우지 않고, 테마 API와 순위 응답 연결', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    assert.match(source, /for \(const key of \['memoHtml', 'memoDelta', 'memoUpdatedAt', 'multiTracking', 'tableSort', 'stockThemes', 'tableWidths'\]\)/);
    assert.match(source, /app\.put\('\/api\/stock-themes'/); assert.match(source, /app\.get\('\/api\/stock-themes'/);
    assert.ok((source.match(/stockThemes\.attach\(/g) || []).length >= 5, '거래대금 상위 · 실시간 조회 · 대주가능 · 미리 받아 둔 응답에 테마를 붙인다');
});

test('"서버에 저장" 백업에 정렬 · 테마가 들어가고, 복원하면 백업 값으로 바뀐다', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    const dir = tmp(), SETTINGS_FILE = path.join(dir, 'user_settings_autosaved.json');
    const themes = createStockThemes({ file: () => SETTINGS_FILE });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ tabs: [], contents: {}, tableSort: { stockTable: { key: '등락률', direction: -1 } }, multiTracking: { cols: '6' } }));
    themes.set({ '005930': '반도체, AI' });
    const routes = {}, app = { post: (url, fn) => { routes['POST ' + url] = fn; }, get: (url, fn) => { routes['GET ' + url] = fn; }, put: (url, fn) => { routes['PUT ' + url] = fn; } };
    const writeJsonAtomically = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
    const getBackupPath = name => path.join(dir, name);
    const backupCode = source.slice(source.indexOf("app.post('/api/settings/backups'"), source.indexOf('function writeJsonAtomically'));
    const serverCode = source.slice(source.indexOf('// 설정 파일에 전용 API가 따로 저장하는 키'), source.indexOf("app.get('/api/settings', (req, res) => {"));
    new Function('app', 'fs', 'path', 'SETTINGS_FILE', 'writeJsonAtomically', 'getBackupPath', 'stockThemes', 'console', serverCode + '\n' + backupCode)(app, fs, path, SETTINGS_FILE, writeJsonAtomically, getBackupPath, themes, { log() {}, error() {} });
    const call = (key, body) => { const out = { code: 200 }; routes[key]({ body }, { set() { return this; }, status(c) { out.code = c; return this; }, json(v) { out.body = v; return this; } }); return out; };
    // 화면이 보내는 전체 설정에는 정렬 · 테마가 없다 → 서버 값이 들어간다
    const saved = call('POST /api/settings/backups', { json: JSON.stringify({ tabs: [], contents: {}, updatedAt: 1 }) }).body;
    const backup = JSON.parse(fs.readFileSync(path.join(dir, saved.filename), 'utf8'));
    assert.deepEqual(backup.tableSort, { stockTable: { key: '등락률', direction: -1 } });
    assert.deepEqual(backup.stockThemes, { '005930': '반도체, AI' });
    assert.deepEqual(backup.multiTracking, { cols: '6' });
    // 그 사이 값이 바뀐 뒤 복원하면 백업 값으로 돌아간다
    themes.set({ '005930': '조선', '000660': 'HBM' });
    call('PUT /api/table-sort', { id: 'transactionTable', state: { key: '테마', direction: 1 } });
    const restored = call('POST /api/settings/restore-server-keys', { tableSort: backup.tableSort, stockThemes: { ...backup.stockThemes, 'bad': 'x', '035420': '' } }).body;
    assert.equal(restored.success, true); assert.equal(restored.themeCount, 1);
    assert.deepEqual(themes.all(), { '005930': '반도체, AI' });
    assert.deepEqual(call('GET /api/table-sort').body.data, { stockTable: { key: '등락률', direction: -1 } });
    // 백업에 해당 항목이 없으면(예전 백업) 지금 값을 그대로 둔다
    themes.set({ '000660': 'HBM' });
    call('POST /api/settings/restore-server-keys', {});
    assert.equal(themes.get('000660'), 'HBM');
});
