'use strict';
// 거래대금 상위 · 실시간 조회 순위의 칸(2026-12-22): 순위 · 시장 · 종목명 · 등락률(소수 1자리) · 체결강도(정수) · 쏠림율 · 거래대금(백만).
// 실제 화면 코드(app.js · 독립창의 서버 갱신 행)가 만든 칸을 머리글 순서와 맞춰 본다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', '..', 'public', name), 'utf8').replace(/\r\n/g, '\n');
const HEAD = ['순위', '시장', '종목명', '등락률', '체결강도', '쏠림율', '거래대금(백만)'];
const item = (rank, rate, strength, amount, concentration) => ({ rank, bigd_rank: rank, stk_cd: '00000' + rank, stk_nm: '종목' + rank, mkt_type: 'K',
    fluc_rt: rate, base_comp_chgr: rate, cntr_str: strength, trde_amt: amount, concentration_rate: concentration });
const items = [item(1, '-6.96', '87.62', '13585997', 49), item(2, '+29.98', '1234.50', '1200500', 4), item(3, '0.00', null, '820000', null), item(4, '+1.20', '0.00', '100', 1)];
const cells = html => [...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(row => [...row[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1].trim()));
const expected = (zero, amounts) => [
    ['1', 'K', '종목1', '-7.0%', '88', '49%', amounts[0]],
    ['2', 'K', '종목2', '+30.0%', '1235', '4%', amounts[1]],
    ['3', 'K', '종목3', zero, '-', '-', amounts[2]],
    ['4', 'K', '종목4', '+1.2%', '-', '1%', amounts[3]]];

test('머리글: 두 화면의 두 표가 같은 칸 순서', () => {
    for (const [file, ids] of [['index.html', ['transactionTable', 'stockTable']], ['rank-independent.html', ['transactionTable']]]) {
        const html = read(file);
        for (const id of ids) {
            const table = html.slice(html.indexOf(`<table id="${id}">`));
            assert.deepEqual([...table.slice(0, table.indexOf('</thead>')).matchAll(/<th\b[^>]*>([^<]*)<\/th>/g)].map(m => m[1]), HEAD, `${file} ${id}`);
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
    const from = source.indexOf('const rows = (info.data.items');
    const rows = new Function('info', 'escape', source.slice(from, source.indexOf('apply({ ...lastSnapshot', from)) + 'return rows;')({ data: { items } }, String);
    const amounts = [13585997, 1200500, 820000, 100].map(value => value.toLocaleString());
    // 독립창의 서버 갱신 행은 예전부터 등락률에 + 부호를 붙이지 않는다.
    assert.deepEqual(cells(rows), expected('0.0%', amounts).map(row => row.map((value, i) => i === 3 ? value.replace('+', '') : value)));
});

test('대주가능 종목 · 관심종목 표의 등락률도 소수 1자리', () => {
    const source = read('app.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from) + from.length));
    const bodies = { efriendTableBody: { innerHTML: '' }, watchlistBody: { innerHTML: '' } };
    const context = vm.createContext({ console: { log() {} }, efriendShowZero: null, lastEfriendStocks: [], window: { rankChartRowAttributes: () => '' },
        document: { getElementById: id => bodies[id] || null } });
    vm.runInContext(part('function formatNumber(', '/**\n * 테이블 렌더링') + part('function renderEfriendTable(', '/**\n * Transaction Rank')
        + part('function renderWatchlistTable(', '\n}\n') + '\n}\n', context);
    context.renderEfriendTable([{ pdno: '000001', prdt_name: '대주', prdy_ctrt: '29.98' }]);
    context.renderWatchlistTable([{ stk_cd: '000002', stk_nm: '관심', flu_rt: '-6.96' }]);
    assert.equal(cells(bodies.efriendTableBody.innerHTML)[0][3], '+30.0%');
    assert.equal(cells(bodies.watchlistBody.innerHTML)[0][3], '-7.0%');
});
