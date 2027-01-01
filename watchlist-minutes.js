'use strict';
// 전고 돌파 표를 조회할 때 이미 받는 ka10095 · ka90008 응답을 분 단위로 남긴다(2026-12-28). 새 증권사 호출은 없다.
//   data/watchlist-minutes/<YYYYMMDD>.jsonl: 한 줄에 하나. ['t', 분, 코드, 현재가, 당일고가, 당일저가, 누적거래량, 누적거래대금(백만원), 체결강도]
//                                          또는 ['p', 분, 코드, 프로그램 순매수 누적(백만원)]
//   과거 날짜를 1분봉으로 채운 't' 줄(2027-01-01, dev/breakout-followup/backfill.cjs)은 뒤에 그 분의 실제 시가 · 고가 · 저가가 더 붙는다. 있으면 그 값으로 봉을 만든다.
//   시가 자리가 0인 줄은 거래가 없던 분의 누적값 기준 줄이라 봉을 만들지 않는다.
// 멀티 차트가 등록되지 않은 전고 돌파 종목의 분봉 · 거래대금 · 체결강도 · 프로그램을 그리는 자료다.
// 보관(사용자 지시 2027-01-01, 이전 7일): 최근 6개월치(거래일 파일 125개). 새 날의 첫 기록이 들어올 때 그보다 오래된 파일을 지운다.
// 표를 열어 두지 않은 시간은 기록이 없다. 그 사이의 거래대금은 나눌 수 없어 막대로 그리지 않는다(MAX_GAP).
// 거래대금 돌파(사용자 지시 2026-12-29): 오늘 분봉(위 분 기록)이 앞선 N거래일의 '분봉 하나 최고 거래대금'보다 크고 양봉이면 돌파다(amountBreak).
//   앞선 날의 값은 이 표를 열어 둔 시간의 기록이 아니라 장이 끝난 뒤 키움 1분봉(ka10080)으로 종목마다 20거래일치를 한 번에 채워
//   data/watchlist-minutes/amount-max.json에 둔다(amount-max-collect.js). 등록 종목의 지난날은 이미 저장된 1분봉 파일에서 읽어 호출하지 않는다.
//   분봉 크기(1 · 2 · 3 · 5 · 10분)별 값은 모두 1분봉을 묶어 만든다. 키움 분봉에는 거래대금이 없어 '분 거래량 × 종가'로 잡는다(멀티 차트의 등록 종목과 같다).
const fs = require('node:fs');
const path = require('node:path');
const { tradeState } = require('./quote-trade');

const OPEN = 480, CLOSE = 1200, MAX_GAP = 2, KEEP_DAYS = 125, SIZES = [1, 2, 3, 5, 10], MAX_KEEP = 500, MAX_COMPARE = 240, LOADED_DAYS = 4, MAX_NAME = 'amount-max.json';
const CODE = /^[0-9A-Za-z]{6}$/, DAY = /^\d{8}$/;
const number = value => { const n = Number(String(value ?? '').replace(/[+,\s]/g, '')); return Number.isFinite(n) ? n : null; };

// 분봉 크기별 묶음의 시작 분. 멀티 차트(public/multi-tracking.js의 bucketOf)와 같은 규칙: 08:00부터 크기 단위로 자른다.
const bucketOf = (minute, size) => size === 1 ? minute : OPEN + Math.floor((minute - OPEN) / size) * size;
const compactDay = dashed => dashed.replaceAll('-', '');

// openDate: 'YYYY-MM-DD' → true · false · null(달력 모름). 주말은 항상 쉬는 날로 본다.
// supplement(code, 'YYYYMMDD'): [{ minute, price, volume(누적) }] — 표를 조회하지 않아 비어 있는 분을 채우는 다른 저장 자료(등록 종목은 체결강도 수집이 매분 남긴 가격 · 거래량).
function createWatchlistMinutes({ directory, keep = KEEP_DAYS, log = () => {}, openDate = null, supplement = null }) {
    const fileOf = day => path.join(directory, `${day}.jsonl`);
    const stores = new Map(); // day → { ticks: Map(code → Map(minute → [...])), program: Map(code → Map(minute → 백만원)) }
    const tracked = new Set(); // 오늘 ka10095로 기록한 종목(프로그램은 이 종목만 남긴다)
    let trackedDay = '';

    function storeOf(day) {
        if (stores.has(day)) { const found = stores.get(day); stores.delete(day); stores.set(day, found); return found; } // 최근에 읽은 날을 뒤로 보낸다
        const store = { ticks: new Map(), program: new Map() };
        stores.set(day, store);
        // 1년치를 보관하므로 읽은 날을 다 들고 있지 않는다(서버 메모리). 버린 날은 파일에서 다시 읽는다.
        while (stores.size > LOADED_DAYS) stores.delete(stores.keys().next().value);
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
    //           한 분이 비어 있으면(2분 사이) 그 사이 거래대금을 한 분에 몰지 않고 두 분에 반씩 나눈다(사용자 지시 2026-12-29, 1분봉이 두 배로 커 보이면 안 됨).
    //  estimated: 나눠 넣은 분 목록. 거래대금 돌파 판정은 이 분의 값을 더하지 않는다(실제 분포를 모르므로 실제보다 크게 잡아 틀린 통과를 만들지 않는다).
    //  program: [분, 프로그램 누적 순매수(원)]
    function read(code, day) {
        if (!CODE.test(String(code || '')) || !DAY.test(String(day || ''))) return { candles: [], strength: [], amount: [], program: [] };
        const store = storeOf(day), ticks = [...(store.ticks.get(code) || new Map())].sort((a, b) => a[0] - b[0]);
        const candles = [], strength = [], amount = [], estimated = [];
        let before = null;
        for (const [minute, [price, high, low, , total, power, barOpen, barHigh, barLow]] of ticks) {
            // 장 시작(08:00) 앞의 줄은 과거 자료를 채울 때 첫 분의 시가 · 거래대금 기준으로 넣은 것이라 봉으로 그리지 않는다(2027-01-01)
            if (minute < OPEN || barOpen === 0) { if (minute >= OPEN && power != null) strength.push([minute, power]); before = { minute, price, high, low, total }; continue; }
            const joined = before && minute - before.minute <= MAX_GAP;
            const open = joined ? before.price : price;
            let top = Math.max(open, price), bottom = Math.min(open, price);
            if (before && high != null && before.high != null && high > before.high) top = Math.max(top, high);
            if (before && low != null && before.low != null && low > 0 && low < before.low) bottom = Math.min(bottom, low);
            candles.push(barOpen > 0 && barHigh > 0 && barLow > 0 ? [minute, barOpen, barHigh, barLow, price] : [minute, open, top, bottom, price]);
            if (power != null) strength.push([minute, power]);
            if (joined && total != null && before.total != null && total >= before.total) {
                const gap = minute - before.minute, part = (total - before.total) / gap;
                for (let at = before.minute + 1; at <= minute; at++) { amount.push([at, part]); if (gap > 1) estimated.push(at); }
            }
            before = { minute, price, high, low, total };
        }
        // 기록이 비어 있는 분을 다른 저장 자료로 채운다(2026-12-29): 등록 종목은 체결강도 수집이 08:00부터 매분 가격 · 누적 거래량을 남기므로, 표를 닫아 둔 시간에도
        // 그 분의 가격 봉과 거래대금(거래량 차이 × 가격)을 알 수 있다. 앞 분과 이어진(1분 차이) 분만, 이미 있는 분은 건드리지 않는다.
        // 거래대금 최고값(앞선 날)도 종가 × 거래량으로 뽑으므로 같은 방식이다.
        // 과거 날짜를 1분봉으로 채운 종목은 모든 분이 이미 있어 다른 자료로 메우지 않는다(메우면 분봉 묶음의 시가가 앞 종가로 바뀐다, 2027-01-01).
        if (supplement && !ticks.some(([, row]) => row[6] > 0)) {
            let extra = [];
            try { extra = (supplement(code, day) || []).filter(point => Number.isFinite(point.minute) && point.price > 0 && Number.isFinite(point.volume)).sort((a, b) => a.minute - b.minute); } catch { extra = []; }
            const haveCandle = new Set(candles.map(row => row[0])), haveAmount = new Set(amount.map(row => row[0]));
            let last = null;
            for (const point of extra) {
                if (last && point.minute - last.minute === 1 && point.volume >= last.volume && point.minute >= OPEN && point.minute <= CLOSE) {
                    if (!haveCandle.has(point.minute)) { candles.push([point.minute, last.price, Math.max(last.price, point.price), Math.min(last.price, point.price), point.price]); haveCandle.add(point.minute); }
                    if (!haveAmount.has(point.minute)) { amount.push([point.minute, (point.volume - last.volume) * point.price / 1e6]); haveAmount.add(point.minute); }
                }
                last = point;
            }
            candles.sort((a, b) => a[0] - b[0]); amount.sort((a, b) => a[0] - b[0]);
        }
        const program = [...(store.program.get(code) || new Map())].sort((a, b) => a[0] - b[0]).map(([minute, value]) => [minute, Math.round(value * 1000000)]);
        return { candles, strength, amount, estimated, program };
    }
    const has = (code, day) => !!storeOf(day).ticks.get(code)?.size;

    // ---- 거래대금 돌파
    // 한 종목의 그날 분봉 묶음: [시작 분, 시, 고, 저, 종, 거래대금(백만원)]. 묶음 규칙은 멀티 차트와 같다.
    function barsOf(record, size) {
        const groups = new Map();
        for (const row of record.candles) {
            const key = bucketOf(row[0], size), before = groups.get(key);
            groups.set(key, before ? [key, before[1], Math.max(before[2], row[2]), Math.min(before[3], row[3]), row[4], before[5]] : [key, row[1], row[2], row[3], row[4], 0]);
        }
        // 판정에는 실제로 받은 분의 거래대금만 더한다. 비어 있던 분에 나눠 넣은 값(estimated)은 빼므로 묶음 값은 실제보다 작을 수는 있어도
        // 크게 잡히지 않는다(틀린 통과 없음). 그런 묶음은 6번째 칸을 true로 둔다.
        const guessed = new Set(record.estimated || []);
        for (const [minute, value] of record.amount) {
            const group = groups.get(bucketOf(minute, size));
            if (!group) continue;
            if (guessed.has(minute)) group[6] = true; else group[5] += value;
        }
        return [...groups.values()].sort((a, b) => a[0] - b[0]);
    }
    const bars = (code, day, size) => barsOf(read(code, day), size);

    // 앞선 날의 최고값 파일: { v: 2, days: { YYYYMMDD: { 종목코드: [1분, 2분, 3분, 5분, 10분 최고 거래대금(백만원)] } }, members: { 종목코드: 마지막으로 표에서 본 날 } }
    // members는 밤 수집이 어느 종목을 채울지 알려 준다(서버가 다시 시작돼도 이어서). 열흘 넘게 표에 없던 종목은 뺀다.
    const maxFile = path.join(directory, MAX_NAME);
    let maxData = null;
    function loadMax() {
        if (maxData) return maxData;
        maxData = { days: {}, members: {} };
        try {
            const value = JSON.parse(fs.readFileSync(maxFile, 'utf8')), plain = item => item && typeof item === 'object' && !Array.isArray(item);
            if (plain(value?.days)) maxData.days = value.days;
            if (plain(value?.members)) maxData.members = value.members;
        } catch (error) { if (error.code !== 'ENOENT') log(`[Warning] 거래대금 최고값 읽기 실패: ${error.message}`); }
        return maxData;
    }
    function saveMax() {
        try {
            fs.mkdirSync(directory, { recursive: true });
            const temporary = `${maxFile}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify({ v: 2, ...maxData })); fs.renameSync(temporary, maxFile);
        } catch (error) { log(`[Warning] 거래대금 최고값 저장 실패: ${error.message}`); }
    }
    // 키움 1분봉 행({ cntr_tm, cur_prc, trde_qty }) → 분봉 크기별 하루 최고 거래대금. 08:00~20:00의 분만, 분마다 |종가| × 거래량.
    function maximaOf(rows) {
        const amounts = new Map();
        for (const row of Array.isArray(rows) ? rows : []) {
            const time = String(row?.cntr_tm || '');
            if (time.length < 12) continue;
            const minute = Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12));
            // amount(백만원)가 있으면(LS 분봉의 실제 거래대금) 그대로, 없으면 키움 분봉의 종가 × 거래량으로 추정한다.
            const amount = row.amount !== undefined ? Number(row.amount) : Math.abs(Number(String(row.cur_prc ?? '').replace(/[,+\s]/g, ''))) * Math.abs(Number(String(row.trde_qty ?? '').replace(/[,+\s]/g, ''))) / 1e6;
            if (!(minute >= OPEN && minute <= CLOSE) || !Number.isFinite(amount)) continue;
            amounts.set(minute, (amounts.get(minute) || 0) + amount);
        }
        return SIZES.map(size => {
            const groups = new Map();
            for (const [minute, amount] of amounts) groups.set(bucketOf(minute, size), (groups.get(bucketOf(minute, size)) || 0) + amount);
            return Math.round(Math.max(0, ...groups.values()) * 1000) / 1000;
        });
    }
    function setMaxima(day, code, values) {
        if (!DAY.test(day) || !CODE.test(String(code)) || !Array.isArray(values) || values.length !== SIZES.length || !values.every(Number.isFinite)) return false;
        const data = loadMax();
        (data.days[day] ||= {})[code] = values;
        for (const old of Object.keys(data.days).sort().slice(0, Math.max(0, Object.keys(data.days).length - MAX_KEEP))) delete data.days[old];
        saveMax();
        return true;
    }
    const hasMaxima = (day, code) => Array.isArray(loadMax().days[day]?.[code]);
    // 표를 조회할 때마다 호출한다(파일은 새 종목 · 새 날일 때만 다시 쓴다).
    function touchMembers(day, codes) {
        if (!DAY.test(day)) return;
        const data = loadMax();
        let changed = false;
        for (const code of codes || []) if (CODE.test(String(code)) && data.members[code] !== day) { data.members[code] = day; changed = true; }
        // 열흘(거래일 7일 안팎) 넘게 표에 안 보인 종목은 밤 수집 대상에서 뺀다
        const cutoff = compactDay(new Date(Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`) - 10 * 86400000).toISOString().slice(0, 10));
        for (const [code, seen] of Object.entries(data.members)) if (seen < cutoff) { delete data.members[code]; changed = true; }
        if (changed) saveMax();
    }
    const members = () => Object.keys(loadMax().members);
    // 그날 표에서 본 종목(분 기록 · 밤 수집 대상)과 그 분의 기록 여부: 표를 조회하지 않아도 분 기록을 이어 가는 수집기(watchlist-minute-recorder.js)가 쓴다.
    const membersOn = day => Object.entries(loadMax().members).filter(([, seen]) => seen === day).map(([code]) => code);
    const hasTick = (day, code, minute) => !!storeOf(day).ticks.get(code)?.has(minute);
    const maxima = day => loadMax().days[day] || null;
    const isOpenDay = dashed => {
        const weekday = new Date(dashed + 'T00:00:00Z').getUTCDay();
        return weekday !== 0 && weekday !== 6 && (openDate ? openDate(dashed) !== false : true);
    };
    // day(YYYYMMDD) 앞의 거래일 n개(가까운 날부터, 최대 MAX_COMPARE). 표를 한 번 만들 때 종목마다 부르므로 1분 동안 재사용한다.
    const priorCache = new Map();
    function priorOpenDays(day, n) {
        const key = `${day}|${n}`, cached = priorCache.get(key);
        if (cached && Date.now() - cached.at < 60000) return cached.days;
        const found = [], base = Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`);
        for (let i = 1; i <= 400 && found.length < Math.min(n, MAX_COMPARE); i++) {
            const dashed = new Date(base - i * 86400000).toISOString().slice(0, 10);
            if (isOpenDay(dashed)) found.push(compactDay(dashed));
        }
        if (priorCache.size >= 50) priorCache.clear();
        priorCache.set(key, { at: Date.now(), days: found });
        return found;
    }
    // 거래대금 돌파 판정: day(YYYYMMDD)에 size분봉 하나가 직전 days거래일의 분봉 하나 최고 거래대금(prior)보다 크고 그 분봉이 양봉(종가 > 시가)이면 통과.
    //  reason: 'ok' | 'no-today'(그날 분 기록 없음) | 'no-prior'(앞선 날의 최고값 기록이 이 종목에 없음). covered: 비교에 쓴 날 수.
    function amountBreak(code, day, { size = 3, days = 10 } = {}) {
        const index = SIZES.indexOf(Number(size));
        if (!CODE.test(String(code || '')) || !DAY.test(String(day || '')) || index < 0) return { pass: false, reason: 'no-today', prior: 0, covered: 0, bar: null };
        const today = bars(code, day, SIZES[index]);
        if (!today.length) return { pass: false, reason: 'no-today', prior: 0, covered: 0, bar: null };
        let prior = 0, covered = 0;
        for (const past of priorOpenDays(day, days)) {
            const value = maxima(past)?.[code]?.[index];
            if (Number.isFinite(value) && value > 0) { covered++; prior = Math.max(prior, value); }
        }
        if (!covered) return { pass: false, reason: 'no-prior', prior: 0, covered: 0, bar: null };
        const hit = today.find(bar => bar[5] > prior && bar[4] > bar[1]);
        return { pass: !!hit, reason: 'ok', prior, covered, bar: hit ? { minute: hit[0], open: hit[1], close: hit[4], amount: hit[5] } : null };
    }
    return { recordTicks, recordProgram, read, has, bars, maxima, maximaOf, setMaxima, hasMaxima, touchMembers, members, membersOn, hasTick, priorOpenDays, amountBreak, _stores: stores };
}

module.exports = { createWatchlistMinutes, SIZES };
