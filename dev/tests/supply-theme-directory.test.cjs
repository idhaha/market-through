'use strict';
// 종목추가 창의 테마 저장과, 증권사 조회가 안 될 때 저장해 둔 종목 목록으로 하는 자동완성(2026-12-07).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSupplyStore } = require('../../supply-store');
const { createConcentrationChartService } = require('../../concentration-chart');
process.env.KIWOOM_APPKEY = 'k'; process.env.KIWOOM_SECRETKEY = 's';
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('테마는 안 넘기면 유지하고, 뺐다가 다시 넣어도 남으며, 빈 글자로 지운다', t => {
    const store = createSupplyStore({ directory: temp(t) });
    const stock = extra => ({ code: '005930', name: '삼성전자', ...extra });
    store.configure([stock({ theme: '반도체' })], 0);
    assert.equal(store.configure([stock()], 1).stocks[0].theme, '반도체');
    store.configure([], 2);
    assert.equal(store.configure([stock()], 3).stocks[0].theme, '반도체');
    assert.equal(store.configure([stock({ theme: '' })], 4).stocks[0].theme, undefined);
});

test('종목 목록은 받으면 파일로 남기고, 조회가 막히면 그 파일로 검색한다. 파일도 없으면 원래 오류를 낸다', async t => {
    const file = path.join(temp(t), 'stock-directory.json');
    const make = post => createConcentrationChartService({ axios: { post }, marketCache: {}, getAccessToken: async () => 'token', pause: async () => {}, directoryFile: file });
    const blocked = async () => { throw new Error('증권사 호출이 꺼져 있습니다'); };
    await assert.rejects(make(blocked).searchStocksReady('삼성'), /꺼져/);
    await make(async (url, body) => ({ data: { return_code: 0, list: body.mrkt_tp === '0' ? [{ code: '005930', name: '삼성전자', marketCode: '0' }] : [] }, headers: {} })).searchStocksReady('삼성');
    assert.ok(fs.existsSync(file));
    assert.deepEqual((await make(blocked).searchStocksReady('삼성')).map(row => row.code), ['005930']);
});
