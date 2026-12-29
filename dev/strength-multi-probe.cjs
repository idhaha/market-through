'use strict';
// 체결강도를 키움 · LS에서 받을 수 있는지 확인하는 시험 (2026-12-07). 조회만 하고 주문은 내지 않는다. 한투는 부르지 않는다.
//   키움(28 계좌 앱키: 기본 앱키 웹소켓과 겹치지 않게): ka10046(시간별, 연속조회) · ka10047(일별) · ka10095(여러 종목 한 번에)
//   LS: t1475(체결강도추이) · t8407(여러 종목 현재가)
// Usage: node dev/strength-multi-probe.cjs [kiwoom|ls|all|batch] [출력폴더]
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
const axios = require('axios');
const { createKiwoomKeyToken } = require('../kiwoom-key-token');

const kstNow = () => new Date(Date.now() + 9 * 3600000).toISOString();
const which = process.argv[2] || 'all';
const out = path.resolve(process.argv[3] || path.join(root, 'outputs', 'strength-multi', kstNow().slice(0, 10)));
fs.mkdirSync(out, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = msg => { const line = `${kstNow().slice(11, 19)} ${msg}`; console.log(line); fs.appendFileSync(path.join(out, 'log.txt'), line + '\n'); };
const save = (name, data) => fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(data, null, 1));
const CHECK = ['005930', '086520', '004980'];

// 80종목 묶음 시험용: 로컬에 저장 자료가 있는 종목 코드를 빌리고, 앞에 비교용 3종목을 둔다.
function codes80() {
    const found = new Set(CHECK);
    for (const folder of ['kiwoom-daily', 'kiwoom-minute', 'ls-turnover', 'supply', 'kis-supply']) {
        try { for (const name of fs.readdirSync(path.join(root, 'data', folder))) { const m = name.match(/^(\d{6})(?![0-9])/); if (m) found.add(m[1]); } } catch {}
    }
    for (const code of ['000660', '373220', '207940', '005380', '000270', '068270', '035420', '105560', '055550', '012330', '005490', '028260', '035720', '051910', '006400', '032830', '086790', '003670', '066570']) found.add(code);
    return [...found].slice(0, 80);
}

async function post(url, body, headers, label) {
    const started = Date.now();
    try {
        const r = await axios.post(url, body, { headers, timeout: 15000, validateStatus: () => true });
        return { status: r.status, data: r.data || {}, headers: r.headers, ms: Date.now() - started };
    } catch (e) { log(`${label} 요청 실패: ${e.message}`); return { status: 0, data: {}, headers: {}, ms: Date.now() - started }; }
}
const listOf = data => Object.entries(data || {}).find(([, v]) => Array.isArray(v)) || [null, []];

async function kiwoom() {
    const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(),
        file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios, log: m => log('토큰: ' + m) });
    const call = async (endpoint, api, body, next = '') => {
        await sleep(1100);
        return post('https://api.kiwoom.com/api/dostk/' + endpoint, body, { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await token.get(), 'api-id': api, 'cont-yn': next ? 'Y' : 'N', 'next-key': next }, api);
    };
    // ① ka10046: 삼성전자 하루치를 연속조회로 어디까지 받는지
    const pages = []; let next = '', rows = [];
    for (let page = 1; page <= 15; page++) {
        const r = await call('mrkcond', 'ka10046', { stk_cd: '005930' }, next);
        const [key, list] = listOf(r.data);
        log(`키움 ka10046 ${page}쪽: HTTP ${r.status} 코드 ${r.data.return_code} ${r.data.return_msg || ''} · ${key} ${list.length}행 · ${list[0]?.cntr_tm}~${list.at(-1)?.cntr_tm} · cont ${r.headers['cont-yn']} · ${r.ms}ms`);
        pages.push({ status: r.status, data: r.data }); rows = rows.concat(list);
        if (r.headers['cont-yn'] !== 'Y' || !list.length || String(list.at(-1)?.cntr_tm || '') < '090000') break;
        next = r.headers['next-key'] || '';
    }
    save('kiwoom-ka10046', { pages: pages.length, rows });
    // ② ka10047: 일별
    const daily = await call('mrkcond', 'ka10047', { stk_cd: '005930' });
    const [dkey, dlist] = listOf(daily.data);
    log(`키움 ka10047: HTTP ${daily.status} 코드 ${daily.data.return_code} · ${dkey} ${dlist.length}행 · 첫 행 ${JSON.stringify(dlist[0])} · cont ${daily.headers['cont-yn']}`);
    save('kiwoom-ka10047', daily.data);
    // ③ ka10095: 여러 종목 한 번에(KRX 코드 · 통합 _AL)
    const codes = codes80();
    for (const [name, suffix] of [['krx', ''], ['al', '_AL']]) {
        const r = await call('stkinfo', 'ka10095', { stk_cd: codes.map(c => c + suffix).join('|') });
        const list = r.data.atn_stk_infr || listOf(r.data)[1];
        const filled = list.filter(x => String(x.cntr_str ?? '').trim() !== '');
        log(`키움 ka10095(${name}) ${codes.length}종목 요청: HTTP ${r.status} 코드 ${r.data.return_code} ${r.data.return_msg || ''} · ${list.length}행 · 체결강도 있는 행 ${filled.length} · cont ${r.headers['cont-yn']} · ${r.ms}ms`);
        for (const c of CHECK) { const x = list.find(v => String(v.stk_cd || '').includes(c)); log(`  ${c}: cntr_str ${x?.cntr_str} · 현재가 ${x?.cur_prc} · 체결시간 ${x?.cntr_tm ?? x?.tm} · 누적거래량 ${x?.trde_qty}`); }
        save('kiwoom-ka10095-' + name, r.data);
    }
}

async function ls() {
    const auth = await post('https://openapi.ls-sec.co.kr:8080/oauth2/token', new URLSearchParams({ grant_type: 'client_credentials', appkey: process.env.LS_APPKEY_73 || '', appsecretkey: process.env.LS_SECRETKEY_73 || '', scope: 'oob' }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' }, 'LS 토큰');
    if (!auth.data.access_token) throw Error('LS 토큰 발급 실패 HTTP ' + auth.status);
    const call = async (tr, body, cont = '', key = '') => {
        await sleep(1200);
        return post('https://openapi.ls-sec.co.kr:8080/stock/market-data', body, { authorization: 'Bearer ' + auth.data.access_token, 'Content-Type': 'application/json; charset=utf-8', tr_cd: tr, tr_cont: cont || 'N', tr_cont_key: key }, tr);
    };
    const t1475 = async (label, input, cont, key) => {
        const r = await call('t1475', { t1475InBlock: { shcode: '005930', vptype: '0', datacnt: 0, date: 0, time: 0, rankcnt: 0, gubun: '0', ...input } }, cont, key);
        const list = r.data.t1475OutBlock1 || [];
        log(`LS t1475 ${label}: HTTP ${r.status} ${r.data.rsp_cd} ${r.data.rsp_msg || ''} · ${list.length}행 · OutBlock ${JSON.stringify(r.data.t1475OutBlock)} · 첫 ${JSON.stringify(list[0])} · 끝 ${list.at(-1)?.datetime} · cont ${r.headers.tr_cont} · ${r.ms}ms`);
        save('ls-t1475-' + label, r.data);
        return { r, list, next: r.data.t1475OutBlock || {} };
    };
    // ① 시간별: 첫 쪽, 이어 받기 2쪽, 건수 지정
    let prev = await t1475('time-1', {});
    for (let page = 2; page <= 3 && prev.list.length; page++) prev = await t1475('time-' + page, { date: Number(prev.next.date) || 0, time: Number(prev.next.time) || 0, rankcnt: Number(prev.next.rankcnt) || 0 }, 'Y', prev.r.headers.tr_cont_key || '');
    await t1475('time-cnt400', { datacnt: 400 });
    // ② 일별, ③ 지난 날짜 지정
    await t1475('day', { vptype: '1' });
    await t1475('past', { date: 20261204 });
    // ④ 여러 종목 한 번에(최대 50)
    const codes = codes80().slice(0, 50);
    const r = await call('t8407', { t8407InBlock: { nrec: codes.length, shcode: codes.join('') } });
    const list = r.data.t8407OutBlock1 || [];
    log(`LS t8407 ${codes.length}종목 요청: HTTP ${r.status} ${r.data.rsp_cd} ${r.data.rsp_msg || ''} · ${list.length}행 · 체결강도(chdegree) 있는 행 ${list.filter(x => String(x.chdegree ?? '') !== '').length} · ${r.ms}ms`);
    for (const c of CHECK) { const x = list.find(v => v.shcode === c); log(`  ${c}: chdegree ${x?.chdegree} · 현재가 ${x?.price} · 거래량 ${x?.volume}`); }
    save('ls-t8407', r.data);
}

// 묶음 크기 확인(80 · 100종목 키움, 50 + 30종목 LS). 종목 목록은 ka10099 한 번으로 받는다.
async function batch() {
    const token = createKiwoomKeyToken({ appKey: (process.env.KIWOOM_APPKEY_28 || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY_28 || '').trim(), file: path.join(root, 'data', 'kiwoom-token', 'token-28.json'), http: axios });
    const kw = async (api, body) => { await sleep(1100); return post('https://api.kiwoom.com/api/dostk/stkinfo', body, { 'Content-Type': 'application/json;charset=UTF-8', authorization: 'Bearer ' + await token.get(), 'api-id': api }, api); };
    const first = await kw('ka10099', { mrkt_tp: '0' });
    const listed = first.data.list || [];
    log(`ka10099: HTTP ${first.status} 코드 ${first.data.return_code} ${first.data.return_msg || ''} · ${listed.length}행 · 첫 행 키 ${Object.keys(listed[0] || {}).join(',')} · 코드 예 ${listed.slice(0, 3).map(x => x.code).join(' ')}`);
    const all = [...new Set([...codes80(), ...listed.map(x => String(x.code || '').trim()).filter(c => /^[0-9]{5}0$/.test(c))])];
    for (const size of [80, 100]) {
        const r = await kw('ka10095', { stk_cd: all.slice(0, size).join('|') });
        const list = r.data.atn_stk_infr || [];
        log(`키움 ka10095 ${size}종목 한 번: HTTP ${r.status} 코드 ${r.data.return_code} · ${list.length}행 · 체결강도 있는 행 ${list.filter(x => String(x.cntr_str ?? '').trim() !== '').length} · cont ${r.headers['cont-yn']} · ${r.ms}ms`);
    }
    const auth = await post('https://openapi.ls-sec.co.kr:8080/oauth2/token', new URLSearchParams({ grant_type: 'client_credentials', appkey: process.env.LS_APPKEY_73 || '', appsecretkey: process.env.LS_SECRETKEY_73 || '', scope: 'oob' }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' }, 'LS 토큰');
    for (const group of [all.slice(0, 50), all.slice(50, 80)].filter(g => g.length)) {
        await sleep(1200);
        const r = await post('https://openapi.ls-sec.co.kr:8080/stock/market-data', { t8407InBlock: { nrec: group.length, shcode: group.join('') } }, { authorization: 'Bearer ' + auth.data.access_token, 'Content-Type': 'application/json; charset=utf-8', tr_cd: 't8407', tr_cont: 'N', tr_cont_key: '' }, 't8407');
        log(`LS t8407 ${group.length}종목 한 번: HTTP ${r.status} ${r.data.rsp_cd} · ${(r.data.t8407OutBlock1 || []).length}행 · ${r.ms}ms`);
    }
}

(async () => {
    if (which === 'batch') return batch();
    log(`시험 시작: ${which} · 비교 종목 ${CHECK.join(' ')} · 묶음 ${codes80().length}종목`);
    if (which !== 'ls') await kiwoom().catch(e => log('키움 중단: ' + e.message));
    if (which !== 'kiwoom') await ls().catch(e => log('LS 중단: ' + e.message));
    log('시험 끝');
})();
