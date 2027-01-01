'use strict';
// 거래대금 상위 · 실시간 조회 순위의 칸(2026-12-22): 순위 · 시장 · 종목명 · 등락률(소수 1자리) · 체결강도(정수) · 프로그램 순매수(백만, 부호) · 쏠림율 · 거래대금(백만).
// 실제 화면 코드(app.js · 독립창의 서버 갱신 행)가 만든 칸을 머리글 순서와 맞춰 본다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', '..', 'public', name), 'utf8').replace(/\r\n/g, '\n');
const HEAD = ['순위', '시장', '테마', '종목명', '등락률', '체결강도', '프로그램(백만)', '쏠림율', '거래대금(백만)', '시가총액(억)'];
const item = (rank, rate, strength, amount, concentration, program, theme, cap) => ({ rank, bigd_rank: rank, stk_cd: '00000' + rank, stk_nm: '종목' + rank, mkt_type: 'K',
    fluc_rt: rate, base_comp_chgr: rate, cntr_str: strength, trde_amt: amount, concentration_rate: concentration, prm_netprps_amt: program, theme, mkt_cap: cap });
const items = [item(1, '-6.96', '87.62', '13585997', 49, -12345, '2차전지, 반도체', '4012345'), item(2, '+29.98', '1234.50', '1200500', 4, 2500, 'AI', '1234.4'), item(3, '0.00', null, '820000', null, null), item(4, '+1.20', '0.00', '100', 1, 0, '', '0')];
const cells = html => [...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(row => [...row[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1].trim()));
const expected = (zero, amounts) => [
    ['1', 'K', '2차전지', '종목1', '-7.0%', '88', '-12,345', '49%', amounts[0], '4,012,345'],
    ['2', 'K', 'AI', '종목2', '+30.0%', '1235', '+2,500', '4%', amounts[1], '1,234'],
    ['3', 'K', '＋', '종목3', zero, '-', '-', '-', amounts[2], '-'],
    ['4', 'K', '＋', '종목4', '+1.2%', '-', '0', '1%', amounts[3], '-']];

test('머리글: 두 화면의 두 표가 같은 칸 순서', () => {
    for (const [file, ids] of [['index.html', ['transactionTable', 'stockTable']], ['rank-independent.html', ['transactionTable']]]) {
        const html = read(file);
        for (const id of ids) {
            const table = html.slice(html.indexOf(`<table id="${id}">`));
            assert.deepEqual([...table.slice(0, table.indexOf('</thead>')).matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(m => m[1].replace(/<br>/g, '')), HEAD, `${file} ${id}`);
        }
    }
});

test('메인 화면의 두 표: 머리글 순서대로 · 등락률 소수 1자리 · 체결강도 정수', async () => {
    const source = read('app.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from) + from.length));
    const transactionBody = { innerHTML: '' }, tableBody = { innerHTML: '' };
    const context = vm.createContext({
        transactionBody, tableBody, isCapturing: false, mrktTpSelect: { value: '000' }, stexTpSelect: { value: '3' }, rankEtfQuery: () => '',
        console: { log() {}, warn() {}, error(...args) { throw new Error(args.join(' ')); } },
        fetch: async () => ({ json: async () => ({ success: true, items }) }),
        window: { rankChartRowAttributes: () => '', getRankChartState: () => ({ selection: {} }) }
    });
    vm.runInContext(part('function formatNumber(', '/**\n * 테이블 렌더링') + part('function renderTable(', '/**\n * 한국투자증권')
        + part('let transactionRankRequest = 0;', '/**'), context);
    await context.loadTransactionRank({ refreshMarketCharts: false, listOnly: true });
    context.renderTable(items);
    const amounts = ['13,585,997', '1,200,500', '820,000', '100'];
    assert.deepEqual(cells(transactionBody.innerHTML), expected('0.0%', amounts));
    assert.deepEqual(cells(tableBody.innerHTML), expected('0.0%', amounts));
});

test('독립창의 서버 갱신 행도 같은 칸', () => {
    const source = read('rank-independent-client.js');
    const from = source.indexOf('const themeCell = ');
    const rows = new Function('info', 'escape', 'window', source.slice(from, source.indexOf('apply({ ...lastSnapshot', from)) + 'return rows;')({ data: { items } }, String, {});
    const amounts = [13585997, 1200500, 820000, 100].map(value => value.toLocaleString());
    // 독립창의 서버 갱신 행은 예전부터 등락률에 + 부호를 붙이지 않는다.
    assert.deepEqual(cells(rows), expected('0.0%', amounts).map(row => row.map((value, i) => i === 4 ? value.replace('+', '') : value)));
});

test('대주가능 종목 표의 등락률도 소수 1자리', () => {
    const source = read('app.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from) + from.length));
    const bodies = { efriendTableBody: { innerHTML: '' } };
    const context = vm.createContext({ console: { log() {} }, efriendShowZero: null, lastEfriendStocks: [], window: { rankChartRowAttributes: () => '' },
        document: { getElementById: id => bodies[id] || null } });
    vm.runInContext(part('function formatNumber(', '/**\n * 테이블 렌더링') + part('function renderEfriendTable(', '/**\n * Transaction Rank'), context);
    context.renderEfriendTable([{ pdno: '000001', prdt_name: '대주', prdy_ctrt: '29.98' }]);
    assert.equal(cells(bodies.efriendTableBody.innerHTML)[0][4], '+30.0%');
});

// 관심종목 표(2026-12-23): 거래대금 상위 표와 같은 10칸(순위 · 시장 · 테마 · 종목명 · 등락률 · 체결강도 · 프로그램 · 쏠림율 · 거래대금 · 시가총액)
test('관심종목 표: 머리글과 칸이 거래대금 상위 표와 같다', () => {
    const html = read('index.html');
    const table = html.slice(html.indexOf('<table id="watchlistTable">'));
    // 2026-12-31: 전고 돌파 표만 쏠림율 자리에 '돌파 배수'(감지 분봉 거래대금 ÷ 앞선 날 분봉 최고)를 둔다.
    assert.deepEqual([...table.slice(0, table.indexOf('</thead>')).matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(m => m[1].replace(/<br>/g, '')), HEAD.map(name => name === '쏠림율' ? '돌파배수' : name));
    const source = read('app.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from) + from.length));
    const bodies = { watchlistBody: { innerHTML: '' } };
    const context = vm.createContext({ console: { log() {} }, window: { rankChartRowAttributes: () => '' }, document: { getElementById: id => bodies[id] || null } });
    vm.runInContext(part('function formatNumber(', '/**\n * 테이블 렌더링') + part('function renderWatchlistTable(', '/** 관심종목 카드 제목 옆 요약'), context);
    context.renderWatchlistTable(items);
    const noRatio = expected('0.0%', ['13,585,997', '1,200,500', '820,000', '100']).map(row => row.map((value, i) => i === 7 ? '-' : value));
    assert.deepEqual(cells(bodies.watchlistBody.innerHTML), noRatio, '감지 분봉이 없는 표(신고가 방식)는 -');
    context.renderWatchlistTable([{ ...items[0], amount_bar: { amount: 2539.4, prior: 732, covered: 3 } }, { ...items[1], amount_bar: { amount: 600, prior: 0 } }]);
    assert.deepEqual(cells(bodies.watchlistBody.innerHTML).map(row => row[7]), ['3.47배', '-']);
    assert.match(bodies.watchlistBody.innerHTML, /title="감지 분봉 2,539백만 ÷ 앞선 3일 분봉 최고 732백만"/);
    context.renderWatchlistTable([]);
    assert.match(bodies.watchlistBody.innerHTML, /colspan="10"/);
});

// 체결강도 100 이상(표시값 기준)은 붉은 글자(price-up)
test('체결강도 100 이상만 붉은 글자 클래스', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'public', 'app.js'), 'utf8');
    const m = src.match(/function strengthClass\(value\) \{[\s\S]*?\n\}/);
    assert.ok(m, 'strengthClass 함수가 있어야 한다');
    const strengthClass = new Function(`${m[0]}; return strengthClass;`)();
    assert.equal(strengthClass('100.4'), 'price-up');
    assert.equal(strengthClass('99.4'), '');
    assert.equal(strengthClass('150'), 'price-up');
    assert.equal(strengthClass(''), '');
    assert.equal(strengthClass(null), '');
});

// 프로그램 순매수는 부호로 색을 나누고(빨강 양수 · 파랑 음수), 없으면 '-'
test('프로그램 순매수 색 클래스와 표시', () => {
    const source = read('app.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from) + from.length));
    const context = vm.createContext({});
    vm.runInContext(part('function formatProgramNetBuy(', '// 체결강도 100 이상') + part('function getPriceClass(', '/**\n * 테이블 렌더링'), context);
    assert.equal(context.formatProgramNetBuy(1234567), '+1,234,567');
    assert.equal(context.formatProgramNetBuy(-50), '-50');
    assert.equal(context.formatProgramNetBuy(0), '0');
    assert.equal(context.formatProgramNetBuy(null), '-');
    assert.equal(context.formatProgramNetBuy(''), '-');
    assert.equal(context.getPriceClass(5), 'price-up');
    assert.equal(context.getPriceClass(-5), 'price-down');
});
