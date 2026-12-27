'use strict';
// 전고 돌파 표를 조회할 때 이미 받는 ka10095 · ka90008 응답을 분 단위로 남긴다(2026-12-28). 새 증권사 호출은 없다.
//   data/watchlist-minutes/<YYYYMMDD>.jsonl: 한 줄에 하나. ['t', 분, 코드, 현재가, 당일고가, 당일저가, 누적거래량, 누적거래대금(백만원), 체결강도]
//                                          또는 ['p', 분, 코드, 프로그램 순매수 누적(백만원)]
// 멀티 차트가 등록되지 않은 전고 돌파 종목의 분봉 · 거래대금 · 체결강도 · 프로그램을 그리는 자료다.
// 보관(사용자 지시 2026-12-28): 최근 7일치(거래일 파일 7개). 새 날의 첫 기록이 들어올 때 그보다 오래된 파일을 지운다.
// 표를 열어 두지 않은 시간은 기록이 없다. 그 사이의 거래대금은 나눌 수 없어 막대로 그리지 않는다(MAX_GAP).
const fs = require('node:fs');
const path = require('node:path');
const { tradeState } = require('./quote-trade');

const OPEN = 480, CLOSE = 1200, MAX_GAP = 2, KEEP_DAYS = 7;
const CODE = /^[0-9A-Za-z]{6}$/, DAY = /^\d{8}$/;
const number = value => { const n = Number(String(value ?? '').replace(/[+,\s]/g, '')); return Number.isFinite(n) ? n : null; };

function createWatchlistMinutes({ directory, keep = KEEP_DAYS, log = () => {} }) {
    const fileOf = day => path.join(directory, `${day}.jsonl`);
    const stores = new Map(); // day → { ticks: Map(code → Map(minute → [...])), program: Map(code → Map(minute → 백만원)) }
    const tracked = new Set(); // 오늘 ka10095로 기록한 종목(프로그램은 이 종목만 남긴다)
    let trackedDay = '';

    function storeOf(day) {
        if (stores.has(day)) return stores.get(day);
        const store = { ticks: new Map(), program: new Map() };
        stores.set(day, store);
        let text = '';
        try { text = fs.readFileSync(fileOf(day), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 전고 돌파 분 기록 읽기 실패 ${day}: ${error.message}`); }
        for (const line of text.split('\n')) {
            if (!line) continue;
            try { apply(store, JSON.parse(line)); } catch { /* 깨진 줄은 건너뛴다 */ }
        }
        return store;
    }
    function apply(store, row) {
        const [kind, minute, code] = row;
        if (!CODE.test(String(code))) return;
        const into = (map, key) => { if (!map.has(key)) map.set(key, new Map()); return map.get(key); };
        if (kind === 't') into(store.ticks, code).set(minute, row.slice(3));
        else if (kind === 'p') into(store.program, code).set(minute, row[3]);
    }
    function append(day, rows) {
        if (!rows.length) return;
        try {
            fs.mkdirSync(directory, { recursive: true });
            fs.appendFileSync(fileOf(day), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
        } catch (error) { log(`[Warning] 전고 돌파 분 기록 저장 실패 ${day}: ${error.message}`); }
    }
    // 새 날의 첫 기록이 들어올 때 최근 keep일(오늘 포함)보다 오래된 파일을 지운다.
    function prune(day) {
        if (trackedDay !== day) { tracked.clear(); trackedDay = day; }
        let names = [];
        try { names = fs.readdirSync(directory); } catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 전고 돌파 분 기록 폴더 읽기 실패: ${error.message}`); }
        const days = [...new Set([...names.map(name => /^(\d{8})\.jsonl$/.exec(name)?.[1]).filter(Boolean), day])].sort();
        const kept = new Set(days.slice(-keep));
        for (const old of days) {
            if (kept.has(old)) continue;
            stores.delete(old);
            try { fs.unlinkSync(fileOf(old)); } catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 전고 돌파 분 기록 삭제 실패 ${old}: ${error.message}`); }
        }
    }

    // items: [{ code, price, high, low, qty, amount, strength }] — ka10095 한 줄씩. day: 'YYYYMMDD', minute: 한국 시각의 분(0~1439)
    function recordTicks(day, minute, items) {
        if (!DAY.test(day) || !(minute >= OPEN && minute <= CLOSE)) return 0;
        prune(day);
        const store = storeOf(day), lines = [];
        for (const item of items || []) {
            if (!CODE.test(String(item?.code)) || !(item.price > 0)) continue;
            // 오늘 거래가 아직 없는 종목(거래량 0)의 현재가는 어제 종가다. 남기면 첫 봉의 시가가 어제 종가로 잡힌다(2026-12-28). 거래량 항목이 없는 값은 예전처럼 남긴다.
            if (tradeState({ volume: item.qty }) === 'untraded') continue;
            const row = [item.price, item.high ?? null, item.low ?? null, item.qty ?? null, item.amount ?? null, item.strength ?? null];
            const had = store.ticks.get(item.code)?.get(minute);
            if (had && JSON.stringify(had) === JSON.stringify(row)) { tracked.add(item.code); continue; }
            apply(store, ['t', minute, item.code, ...row]); tracked.add(item.code);
            lines.push(['t', minute, item.code, ...row]);
        }
        append(day, lines);
        return lines.length;
    }
    // rows: ka90008 stk_tm_prm_trde_trnsn(tm: HHMMSS, prm_netprps_amt: 누적 순매수 백만원). 분마다 가장 늦은 줄 하나만 남긴다.
    function recordProgram(day, code, rows, minuteNow) {
        if (!DAY.test(day) || !tracked.has(code) || !Array.isArray(rows)) return 0;
        const best = new Map();
        for (const row of rows) {
            const time = String(row?.tm || ''), amount = number(String(row?.prm_netprps_amt ?? '').replace(/^-+/, '-'));
            if (time.length < 4 || amount == null) continue;
            const minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(2, 4));
            if (!(minute >= OPEN && minute <= CLOSE) || minute > minuteNow) continue;
            if (!best.has(minute) || time > best.get(minute).time) best.set(minute, { time, amount });
        }
        const store = storeOf(day), lines = [];
        for (const [minute, { amount }] of best) {
            if (store.program.get(code)?.get(minute) === amount) continue;
            apply(store, ['p', minute, code, amount]); lines.push(['p', minute, code, amount]);
        }
        append(day, lines);
        return lines.length;
    }

    // 한 종목의 그날 분 자료. 값이 없으면 빈 배열.
    //  candles: [분, 시, 고, 저, 종]  — 시가는 앞 기록의 현재가, 고 · 저는 당일 고가 · 저가가 바뀐 분에 그 값을 반영한다.
    //  strength: [분, 체결강도]
    //  amount:  [분, 거래대금(백만원)] — 바로 앞 기록과 MAX_GAP분 안일 때만(표를 열지 않아 비어 있던 시간은 막대로 그리지 않는다).
    //  program: [분, 프로그램 누적 순매수(원)]
    function read(code, day) {
        if (!CODE.test(String(code || '')) || !DAY.test(String(day || ''))) return { candles: [], strength: [], amount: [], program: [] };
        const store = storeOf(day), ticks = [...(store.ticks.get(code) || new Map())].sort((a, b) => a[0] - b[0]);
        const candles = [], strength = [], amount = [];
        let before = null;
        for (const [minute, [price, high, low, , total, power]] of ticks) {
            const joined = before && minute - before.minute <= MAX_GAP;
            const open = joined ? before.price : price;
            let top = Math.max(open, price), bottom = Math.min(open, price);
            if (before && high != null && before.high != null && high > before.high) top = Math.max(top, high);
            if (before && low != null && before.low != null && low > 0 && low < before.low) bottom = Math.min(bottom, low);
            candles.push([minute, open, top, bottom, price]);
            if (power != null) strength.push([minute, power]);
            if (joined && total != null && before.total != null && total >= before.total) amount.push([minute, total - before.total]);
            before = { minute, price, high, low, total };
        }
        const program = [...(store.program.get(code) || new Map())].sort((a, b) => a[0] - b[0]).map(([minute, value]) => [minute, Math.round(value * 1000000)]);
        return { candles, strength, amount, program };
    }
    const has = (code, day) => !!storeOf(day).ticks.get(code)?.size;
    return { recordTicks, recordProgram, read, has, _stores: stores };
}

module.exports = { createWatchlistMinutes };
