'use strict';
// 등록 종목의 직전 거래일 종목선물 수급(분)을 한 번 받아 저장한다(2026-12-08 사용자 요청: 지난 수급 저장).
// LS t8463은 장중에는 '당일 · 전일'만 준다(bgubun 1 = 전일). 전일 자료는 그날 장이 열려 있는 동안 받아야 한다.
// 사용(서버 폴더에서, 거래일 08:45 뒤): node dev/backfill-futures-prev.cjs <직전 거래일 YYYY-MM-DD>
// 토큰은 실행 중인 서버의 것(data/ls-token/token.json)만 쓰고 새로 발급하지 않는다. 이미 마감 행까지 있는 파일은 건너뛴다.
const fs = require('node:fs'), path = require('node:path');
const axios = require('axios');
const { createLsStockFutures } = require('../ls-stock-futures');
const { readServerLsToken } = require('./server-ls-token.cjs');

const date = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { console.error('사용: node dev/backfill-futures-prev.cjs YYYY-MM-DD'); process.exit(1); }
const root = path.join(__dirname, '..'), directory = path.join(root, 'data', 'ls-stock-futures');
const stocks = JSON.parse(fs.readFileSync(path.join(root, 'data', 'supply', 'watchlist.json'), 'utf8')).stocks || [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const service = createLsStockFutures({ http: axios, directory, supply: { summary: () => ({ stocks }) },
    getToken: async () => { const token = readServerLsToken(); if (!token) throw new Error('서버의 LS 토큰이 없습니다'); return token; } });
const read = code => { try { return JSON.parse(fs.readFileSync(path.join(directory, code, date + '.json'), 'utf8')); } catch { return null; } };
const final = saved => (saved?.points || []).some(point => String(point.source_time) >= '160000');

(async () => {
    const count = { 저장: 0, 이미있음: 0, 선물없음: 0, 실패: 0 }, failed = [];
    const contracts = await service.contracts();
    for (const stock of stocks) {
        if (!contracts.get(stock.code)) { count.선물없음++; continue; }
        if (final(read(stock.code))) { count.이미있음++; continue; }
        let done = false, message = '';
        for (let attempt = 0; attempt < 3 && !done; attempt++) {
            if (attempt) await wait(5000);
            // 10분 안 재조회를 막는 서비스 내부 표시를 피하려고 시도마다 새로 만든다.
            const one = createLsStockFutures({ http: axios, directory, supply: { summary: () => ({ stocks }) }, getToken: async () => readServerLsToken() });
            try { await one.query({ code: stock.code, mode: 'minute', date }); } catch (error) { message = String(error.message).slice(0, 80); }
            done = !!read(stock.code)?.points?.length;
        }
        if (done) { count.저장++; console.log(stock.code, stock.name, read(stock.code).points.length + '분', final(read(stock.code)) ? '' : '(마감 행 없음)'); }
        else { count.실패++; failed.push(stock.code); console.log(stock.code, stock.name, '실패', message); }
        await wait(2000);
    }
    console.log(date, JSON.stringify(count), failed.length ? '실패 종목 ' + failed.join(',') : '');
})().catch(error => { console.error('실패: ' + error.message); process.exit(1); });
