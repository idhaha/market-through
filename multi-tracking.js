'use strict';
// 멀티 트래킹 독립창(2026-12-08, docs/MULTI_TRACKING_POLICY.md). 로그인한 사용자 누구나 쓴다(로그인 확인은 server.js의 /api 인증이 한다).
// 이 모듈은 증권사를 부르지 않는다. 다른 카드와 정기 수집이 이미 저장한 파일만 읽는다.
//  - 순위: /api/stock · /api/transaction_rank가 받은 마지막 결과를 메모리에 남겨 두고 읽는다(setRank).
//  - 가격: 오늘은 체결강도 파일의 분 현재가(선), 지난날은 kiwoom-minute 1분봉(캔들). 캔들 파일이 아직 없는 지난날은 체결강도 현재가 선.
//  - 체결강도: strength-service의 stored()(파일만). 수급: 한투 저장소의 분봉 조회(파일만).
//  - 테마 · 순서 변경은 종목추가 창과 같은 등록 목록을 바꾼다. 종목 추가 · 삭제는 막는다.
// 창 연결은 주문창과 같은 두 단계 토큰이다(여는 토큰 5분 · 한 번 → 창 토큰 24시간, 서버 메모리).
const crypto = require('node:crypto');
const fs = require('node:fs');

const LAUNCH_MS = 5 * 60000, GRANT_MS = 86400000;
const RANK_ROWS = 20, MAX_CODES = 20, OPEN = 480, CLOSE = 1200;
const CODE = /^[0-9A-Za-z]{6}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
// 화면 설정(2026-12-09): 메인 화면 설정 파일(user_settings)의 multiTracking 칸에 저장해 어느 PC에서 열어도 같다. 아래 이름과 값만 받는다.
const SETTINGS = { candle: /^(1|2|3|5|10)$/, tab: /^(rank|reg)$/, rankview: /^(all|turnover|views)$/, cols: /^[0-9]{1,2}$/, height: /^[0-9]{3}$/, range: /^(30|50|100|auto)$/,
    strong: /^((ge|le)[0-9]{2,3})?$/, trend: /^(all|up|down)$/, step: /^([1-9]|[12][0-9]|30)$/, method: /^(A|B|C)$/, gap: /^([1-9]|[1-5][0-9]|60)$/, rates: /^(0|0\.[0-9]{1,2}|[1-4](\.[0-9]{1,2})?)$/, ratep: /^(0|0\.[0-9]{1,2}|[1-4](\.[0-9]{1,2})?)$/, angles: /^(0|[1-5]?5|[1-6]0)$/, anglep: /^(0|[1-5]?5|[1-6]0)$/, mas: /^([2-9]|1[0-9]|20)$/, map: /^([2-9]|1[0-9]|20)$/, bars: /^([1-9]|[1-4][0-9]|50)$/, hits: /^([1-9]|[1-4][0-9]|50)$/, unit: /^(qty|amt)$/, pins: /^([0-9A-Za-z]{6}(,[0-9A-Za-z]{6}){0,99})?$/, topmost: /^(true|false)$/, anyday: /^(true|false)$/, 'theme-colors': /^[{][^]{0,4000}[}]$/ };
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const kstMinute = t => { const d = new Date(t + 9 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const inSession = minute => minute >= OPEN && minute <= CLOSE;
const clockMinute = text => Number(text.slice(8, 10)) * 60 + Number(text.slice(10, 12)); // YYYYMMDDHHmmss
const price = value => { const n = Math.abs(Number(String(value ?? '').replace(/[+,]/g, ''))); return Number.isFinite(n) && n > 0 ? n : null; };
const rankCode = value => { const text = String(value || '').replace(/_(AL|NX)$/i, '').replace(/[^0-9A-Za-z]/g, ''); return text.length === 7 && text.startsWith('A') ? text.slice(1) : text; };

function createMultiTracking({ supply, supplyMinute, supplyDays, strength, minuteStore, openDate = () => null, openDelays = () => ({}), marketsOf = () => ({}),
    session, settingsFile = null, daily = null, breakout = null, searchStocks = null, minutes = null, themeWords = null, now = Date.now, log = () => {} }) {
    // ---- 화면 설정 저장: 메인 화면 설정 파일의 한 칸(모든 계정 공통, 메인 화면 설정과 같은 방식)
    function readSettings() {
        try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; } // 깨진 파일은 덮어쓰지 않는다
    }
    const settings = () => (settingsFile && readSettings()?.multiTracking) || null;
    function saveSettings(input) {
        const entries = input && typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : [];
        if (!entries.length || entries.some(([key, value]) => !Object.hasOwn(SETTINGS, key) || typeof value !== 'string' || !SETTINGS[key].test(value)))
            throw failure('잘못된 멀티 트래킹 설정입니다.');
        const all = settingsFile && readSettings();
        // 설정 파일이 없을 때 이 칸만으로 만들면 메인 화면이 빈 설정으로 읽으므로 만들지 않는다.
        if (!all) throw failure('메인 화면 설정 파일이 아직 없어 저장하지 못했습니다.', 409);
        all.multiTracking = { ...(all.multiTracking || {}), ...Object.fromEntries(entries) };
        const file = settingsFile(), temp = `${file}.${process.pid}.mt.tmp`;
        fs.writeFileSync(temp, JSON.stringify(all, null, 2));
        fs.renameSync(temp, file);
    }
    // ---- 이평선 재료(day-ma.js): 저장된 일봉만 읽는다. 아직 필요한 날까지 저장되지 않았으면 503(화면이 잠시 뒤 다시 묻는다).
    function dayMa(input = {}) {
        const code = String(input.target || '').replace(/^stock:/, ''), from = String(input.from || ''), to = String(input.to || '');
        if (!CODE.test(code) || !/^[0-9]{8}$/.test(from) || !/^[0-9]{8}$/.test(to) || from > to) throw failure('잘못된 이평 조회 조건입니다.');
        const dashed = day => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`, compact = day => day.replaceAll('-', '');
        const yesterday = compact(kstDay(now() - 86400000)), through = to < yesterday ? to : yesterday;
        let need = dashed(through);
        if (!openDay(need)) need = previousOpenDay(need);
        const record = daily?.saved(`${code}_AL`);
        if (!record || record.through < compact(need)) throw failure('저장된 일봉이 아직 없습니다.', 503);
        const first = compact(kstDay(Date.parse(dashed(from) + 'T00:00:00+09:00') - 140 * 86400000)); // 60일선에 필요한 앞선 날
        const rows = record.rows.filter(row => row.dt >= first && row.dt <= through).map(row => [String(row.dt), price(row.open_pric), price(row.cur_prc)]).filter(row => row[1] && row[2]);
        return { success: true, target: `stock:${code}`, through, rows };
    }
    // ---- 순위 기억
    const ranks = { turnover: null, views: null };
    function setRank(kind, items) {
        if (!(kind in ranks) || !Array.isArray(items)) return;
        const rows = items.map(item => ({ code: rankCode(item?.stk_cd), name: String(item?.stk_nm || '').trim() })).filter(row => CODE.test(row.code)).slice(0, RANK_ROWS);
        if (rows.length) ranks[kind] = { at: now(), rows };
    }
    // 거래대금 순위가 먼저, 이어서 조회순위에만 있는 종목. 한쪽 목록만 있으면 있는 것만.
    function rankItems(registered) {
        const byCode = new Map();
        for (const kind of ['turnover', 'views']) (ranks[kind]?.rows || []).forEach((row, index) => {
            const item = byCode.get(row.code) || { code: row.code, name: row.name, turnover: null, views: null, registered: registered.has(row.code) };
            if (item[kind] == null) item[kind] = index + 1;
            byCode.set(row.code, item);
        });
        return [...byCode.values()];
    }
    // ---- 저장된 날짜
    const safe = read => { try { return read() || []; } catch { return []; } };
    const datesCache = { at: 0, key: '', value: [] };
    function savedDates(codes, today) {
        const key = today + ':' + codes.join(',');
        if (datesCache.key === key && now() - datesCache.at < 60000) return datesCache.value;
        const days = new Set();
        for (const code of codes) {
            for (const day of safe(() => supplyDays(code))) days.add(day);
            for (const day of safe(() => strength.listDays(code))) days.add(day);
            for (const day of safe(() => minuteStore.days(`${code}_AL`))) days.add(day);
        }
        Object.assign(datesCache, { at: now(), key, value: [...days].filter(day => DAY.test(day) && day < today && openDate(day) !== false).sort() });
        return datesCache.value;
    }
    // 처음 보여 주는 날(2026-12-09, 기존 카드의 당일 = rank-chart-axis.js sessionDay와 같은 규칙):
    // 거래일 08:00부터는 오늘, 그 전이나 휴장일에는 직전 거래일. 그 날 자료가 아직 없으면 자료가 있는 가장 가까운 지난 거래일.
    const openDay = day => openDate(day) !== false && ![0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
    function previousOpenDay(day) {
        for (let i = 1; i <= 14; i++) {
            const past = new Date(Date.parse(day + 'T00:00:00Z') - i * 86400000).toISOString().slice(0, 10);
            if (openDay(past)) return past;
        }
        return day;
    }
    function shownDay(codes, today, minute) {
        const first = openDay(today) && minute >= OPEN ? today : previousOpenDay(today);
        const hasData = day => codes.some(code => safe(() => strength.stored(code, day)).length || safe(() => supplyDays(code)).includes(day));
        for (let day = first, i = 0; i < 10; i++, day = previousOpenDay(day)) if (hasData(day)) return day;
        return first;
    }
    // 종목 카드의 테마 선택에 쓰는 '등록된 모든 테마'(테마 버튼 · 종목 추가 창에서 적은 것 전부, 2026-12-28). 지금 보이는 종목의 테마만이 아니다.
    const themeList = () => { try { const list = themeWords ? themeWords() : []; return Array.isArray(list) ? list.filter(word => typeof word === 'string' && word).slice(0, 500) : []; } catch { return []; } };
    function overview() {
        const config = supply.store.config(), today = kstDay(now()), minute = kstMinute(now());
        const registered = new Set(config.stocks.map(stock => stock.code));
        const items = rankItems(registered);
        // 시장 구분(K · Q): 등록 종목은 등록할 때 저장한 값, 순위에만 있는 종목은 저장된 종목 목록에서(증권사 호출 없음).
        const saved = new Map(config.stocks.map(stock => [stock.code, stock.market || '']));
        let found = {};
        try { found = marketsOf(items.filter(item => !saved.get(item.code)).map(item => item.code)) || {}; } catch {}
        for (const item of items) item.market = saved.get(item.code) || found[item.code] || '';
        const codes = [...new Set([...registered, ...items.map(item => item.code)])];
        const dates = savedDates(codes, today), trading = openDay(today), sessionDay = shownDay(codes, today, minute);
        return { success: true, themeWords: themeList(), today, sessionDay, minute, trading, live: trading && minute >= OPEN && minute <= CLOSE + 1,
            revision: config.revision,
            stocks: config.stocks.map(stock => ({ code: stock.code, name: stock.name, market: stock.market || '', theme: stock.theme || '', keep: !!stock.keep })),
            rank: { turnoverAt: ranks.turnover?.at || null, viewsAt: ranks.views?.at || null, items },
            dates, openDelays: openDelays([...dates, sessionDay, today]) };
    }
    // ---- 멀티 차트(2026-12-27): 전고 돌파 표의 종목들을 같은 칸 구성으로 보여 준다. 종목 · 날짜는 표와 같은 상태(breakout)에서 받는다.
    // 보는 날은 표의 날짜(과거면 그 날), 오늘이면 평소 규칙. 저장된 자료만 읽으며 증권사를 부르지 않는다.
    async function chartOverview() {
        if (!breakout) throw failure('멀티 차트를 쓸 수 없습니다.', 404);
        const view = breakout.view(), listed = await breakout.list();
        const today = kstDay(now()), minute = kstMinute(now());
        const stocks = listed.stocks.map(stock => ({ code: stock.code, name: stock.name, market: stock.market, theme: stock.theme || '', keep: false, manual: !!stock.manual, detected: stock.detected || null, alert: !stock.manual && !!listed.alerts?.includes(stock.code), dropped: !!stock.dropped }));
        const codes = stocks.map(stock => stock.code);
        const dates = savedDates(codes, today), trading = openDay(today);
        const sessionDay = view.date || shownDay(codes, today, minute);
        const shown = view.date && !dates.includes(view.date) ? [...dates, view.date].sort() : dates;
        return { success: true, themeWords: themeList(), today, sessionDay, minute, trading, live: trading && minute >= OPEN && minute <= CLOSE + 1, revision: view.rev,
            stocks, rank: { turnoverAt: null, viewsAt: null, items: [] }, dates: shown, openDelays: openDelays([...shown, sessionDay, today]),
            chart: { date: view.date, rev: view.rev, grp: view.grp, days: view.days, candle: view.candle, amount: !!view.amount, source: listed.source, message: listed.message, hidden: listed.hidden } };
    }
    // ---- 한 종목의 하루: 파일만 읽는다
    const strengthRows = (code, day) => safe(() => strength.stored(code, day))
        .map(point => ({ minute: clockMinute(String(point.time)), value: point.value, price: price(point.price) }))
        .filter(point => inSession(point.minute)).sort((a, b) => a.minute - b.minute);
    function candleRows(code, day) {
        let file = null;
        try { file = minuteStore.read(`${code}_AL`, day.replaceAll('-', '')); } catch {}
        return (file?.rows || []).map(row => [clockMinute(String(row.cntr_tm)), price(row.open_pric), price(row.high_pric), price(row.low_pric), price(row.cur_prc)])
            .filter(row => inSession(row[0]) && row.every(value => value != null)).sort((a, b) => a[0] - b[0]);
    }
    async function supplyRows(code, day) {
        let result;
        try { result = await supplyMinute({ code, mode: 'minute', date: day }); }
        catch { return []; } // 등록 · 보관 종목이 아니면 자료가 없다
        if (result.date !== day) return [];
        const quantity = value => Number.isSafeInteger(value) ? value : null;
        return (result.points || []).map(point => [kstMinute(point.t), quantity(point.foreign), quantity(point.institution), quantity(point.program)])
            .filter(row => inSession(row[0]));
    }
    // B 방식의 세로 1칸(2026-12-11): 그 종목이 지난 6거래일 + 보는 날 지금까지 '1분 동안 움직인 크기'의 중앙값.
    // 체결강도 · 프로그램 따로. 연달은 분끼리만 재고, 프로그램 0은 빈 값. 중앙값이 0이면 평균, 20개 미만이면 없음.
    const CELL_DAYS = 6, CELL_MIN = 20, stepCache = new Map();
    let stepCacheDay = '';
    function steps(rows) {
        const found = [];
        for (let i = 1; i < rows.length; i++) if (rows[i][0] - rows[i - 1][0] === 1) found.push(Math.abs(rows[i][1] - rows[i - 1][1]));
        return found;
    }
    const strengthPairs = rows => rows.filter(point => Number.isFinite(point.value)).map(point => [point.minute, point.value]);
    const programPairs = rows => rows.filter(row => row[3]).map(row => [row[0], row[3]]);
    // 축 높이(2026-12-13, C 방식): 화면 세로축이 담는 값의 범위. 체결강도는 값 + 100, 수급은 프로그램 · 외국인 · 기관 + 0(수량).
    // 마감 축 대비 '그 시각까지의 축' 비율(10분 간격)도 함께 남겨, 장중에 오늘 축이 얼마나 더 자랄지(g)를 지난날에서 읽는다.
    const BUCKET = 10, BUCKETS = (CLOSE - OPEN) / BUCKET + 1;
    function axisOf(kind, rows) { // rows: 체결강도 [[분, 값]] · 수급 [[분, 외국인, 기관, 프로그램]]
        const points = kind === 's' ? rows.map(row => [row[0], [row[1]]]) : rows.map(row => [row[0], row.slice(1)]);
        let lo = kind === 's' ? 100 : 0, hi = lo, next = 0;
        const reach = new Array(BUCKETS).fill(null);
        for (const [minute, values] of points.sort((a, b) => a[0] - b[0])) {
            while (next < BUCKETS && OPEN + next * BUCKET < minute) { reach[next] = hi - lo; next++; }
            for (const value of values) if (Number.isFinite(value) && value !== 0) { if (value < lo) lo = value; if (value > hi) hi = value; }
        }
        while (next < BUCKETS) { reach[next] = hi - lo; next++; }
        const span = hi - lo;
        return span > 0 ? { span, pre: reach.map(value => value / span) } : null;
    }
    const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[sorted.length >> 1]; };
    async function pastDays(kind, code, day) {
        const today = kstDay(now());
        if (stepCacheDay !== today) { stepCache.clear(); curveCache.clear(); stepCacheDay = today; }
        const days = safe(() => kind === 's' ? strength.listDays(code) : supplyDays(code)).filter(item => item < day).sort().slice(-CELL_DAYS);
        const all = [];
        for (const past of days) {
            const key = `${kind}|${code}|${past}`;
            let entry = stepCache.get(key);
            if (!entry) {
                const rows = kind === 's' ? strengthRows(code, past) : await supplyRows(code, past);
                entry = { steps: steps(kind === 's' ? strengthPairs(rows) : programPairs(rows)), axis: axisOf(kind, kind === 's' ? strengthPairs(rows) : rows) };
                if (entry.steps.length || entry.axis) stepCache.set(key, entry);
            }
            all.push(entry);
        }
        return all;
    }
    const pastSteps = async (kind, code, day) => (await pastDays(kind, code, day)).flatMap(entry => entry.steps);
    // 장중 오늘 축 추정용 g(시각): 등록 종목들의 지난 날(종목마다 최근 4일)에서 '그 시각까지의 축 ÷ 마감 축'의 중앙값. 5개 미만이면 없음.
    const curveCache = new Map();
    async function curveOf(kind, day) {
        const key = kind + '|' + day;
        if (curveCache.has(key)) return curveCache.get(key);
        const samples = Array.from({ length: BUCKETS }, () => []);
        for (const stock of supply.store.config().stocks) {
            for (const entry of (await pastDays(kind, stock.code, day)).slice(-4)) if (entry.axis) entry.axis.pre.forEach((value, k) => samples[k].push(value));
            await new Promise(resolve => setImmediate(resolve));
        }
        const curve = samples[0].length >= 5 ? samples.map(list => Math.round(median(list) * 1000) / 1000) : null;
        curveCache.set(key, curve);
        return curve;
    }
    function cellOf(values) {
        if (values.length < CELL_MIN) return null;
        values.sort((a, b) => a - b);
        return values[values.length >> 1] || values.reduce((a, b) => a + b, 0) / values.length || null;
    }
    // 멀티 차트(2026-12-28): 거래대금 막대용 분별 거래대금(백만원). 저장된 분 거래량 × 종가의 근사값이다(등록 종목).
    // 지난 날은 1분봉의 거래량, 오늘은 체결강도 파일의 누적 거래량에서 바로 앞 기록과 2분 안일 때만 차이를 구한다.
    function approxAmount(code, day, today) {
        const out = [];
        if (day < today) {
            let file = null;
            try { file = minuteStore.read(`${code}_AL`, day.replaceAll('-', '')); } catch {}
            for (const row of file?.rows || []) {
                const minute = clockMinute(String(row.cntr_tm)), qty = price(row.trde_qty), close = price(row.cur_prc);
                if (inSession(minute) && qty != null && close != null) out.push([minute, qty * close / 1000000]);
            }
            if (out.length) return out.sort((a, b) => a[0] - b[0]);
        }
        let before = null;
        for (const point of safe(() => strength.stored(code, day)).slice().sort((a, b) => String(a.time).localeCompare(String(b.time)))) {
            const minute = clockMinute(String(point.time)), volume = Number(point.volume), cost = price(point.price);
            if (!inSession(minute) || !Number.isFinite(volume) || cost == null) continue;
            if (before && minute - before.minute <= 2 && volume >= before.volume) out.push([minute, (volume - before.volume) * cost / 1000000]);
            before = { minute, volume };
        }
        return out;
    }
    async function stockDay(code, day, since, chart = false) {
        const today = kstDay(now()), from = row => row[0] >= since;
        const strong = strengthRows(code, day);
        const candles = day < today ? candleRows(code, day) : [];
        const line = strong.filter(point => point.price != null).map(point => [point.minute, point.price]);
        const supplied = await supplyRows(code, day);
        const pastS = await pastDays('s', code, day), pastP = await pastDays('p', code, day);
        const cell = {
            s: cellOf([...pastS.flatMap(entry => entry.steps), ...steps(strengthPairs(strong))]),
            p: cellOf([...pastP.flatMap(entry => entry.steps), ...steps(programPairs(supplied))])
        };
        // 지난 날들의 마감 축 높이 중앙값(C 방식이 장중 오늘 축을 추정할 때 섞는다)
        const spans = entries => { const list = entries.filter(entry => entry.axis).map(entry => entry.axis.span); return list.length ? median(list) : null; };
        const axis = { s: spans(pastS), p: spans(pastP) };
        // 전일 종가(2026-12-18, 같은 날 고침): 가격 오른쪽 등락률(%)의 기준은 HTS와 같도록 **정규장 공식 종가(그 날 바로 앞 거래일 15:30 가격)**다.
        // 일봉 종가(cur_prc)는 NXT 애프터 마감(20:00) 값이라 쓰지 않는다. 저장된 1분봉(최근 7거래일)에서 읽고, 없으면 null(화면이 % 표시를 생략한다).
        const regular = candleRows(code, previousOpenDay(day)).filter(row => row[0] <= 15 * 60 + 30).at(-1);
        const result = {
            base: regular ? regular[4] : null,
            cell, axis,
            price: candles.length ? { type: 'candle', rows: candles.filter(from) } : { type: 'line', rows: line.filter(from) },
            strength: strong.filter(point => Number.isFinite(point.value)).map(point => [point.minute, point.value]).filter(from),
            supply: supplied.filter(from)
        };
        if (!chart) return result;
        // 멀티 차트: 전고 돌파 표를 조회하며 남긴 분 기록(오늘 하루)이 더 촘촘하면 그것을 쓴다. 등록 종목의 저장 자료는 그대로 우선한다.
        const rec = minutes ? minutes.read(code, day.replaceAll('-', '')) : { candles: [], strength: [], amount: [], program: [] };
        // 어느 쪽 자료를 쓸지는 하루 전체의 개수로 정한다(2026-12-29). 바뀐 분만 받을 때(since) 이미 잘린 개수로 비교하면 매번 분 기록으로 갈아타
        // 클라이언트가 아침부터의 선을 버리고 최근 몇 분의 캔들만 남겼다.
        const strengthAll = strong.filter(point => Number.isFinite(point.value)).length;
        // 오늘도 선이 아니라 캔들로 그린다(2026-12-29 사용자 지시): 분 기록(빈 분은 체결강도 가격으로 채운 것)이 선의 절반 이상이면 캔들. 지난날은 예전처럼 더 촘촘한 쪽.
        const candleWins = day === today ? rec.candles.length > 0 && rec.candles.length * 2 >= line.length : rec.candles.length > line.length;
        if (result.price.type === 'line' && candleWins) result.price = { type: 'candle', rows: rec.candles.filter(from) };
        if (rec.strength.length > strengthAll) result.strength = rec.strength.filter(from);
        const programRows = supplied.filter(row => row[3] != null && row[3] !== 0).length;
        result.supplyKind = 'shares';
        if (rec.program.length > programRows) { result.supply = rec.program.map(([minute, value]) => [minute, null, null, value]).filter(from); result.supplyKind = 'amount'; }
        const approx = approxAmount(code, day, today);
        result.amount = (rec.amount.length > approx.length ? rec.amount : approx).filter(from);
        return result;
    }
    async function data(input = {}) {
        const day = String(input.date || ''), since = Number(input.since || 0);
        const codes = [...new Set(String(input.codes || '').split(',').filter(Boolean))];
        if (!DAY.test(day) || day > kstDay(now()) || !codes.length || codes.length > MAX_CODES || codes.some(code => !CODE.test(code)) || !Number.isFinite(since))
            throw failure('잘못된 멀티 트래킹 조회 조건입니다.');
        const stocks = {}, chart = input.chart === '1';
        for (const code of codes) {
            stocks[code] = await stockDay(code, day, since, chart);
            await new Promise(resolve => setImmediate(resolve)); // 파일 읽기가 이어져도 다른 요청 · 주문 감시가 밀리지 않게
        }
        // 오늘을 볼 때만 장중 축 성장 곡선이 필요하다(지난 날은 그날 마감 축을 그대로 쓴다)
        const curve = day === kstDay(now()) ? { s: await curveOf('s', day), p: await curveOf('p', day) } : null;
        return { success: true, date: day, since, stocks, curve };
    }
    // ---- 테마 · 순서 변경(종목 구성은 그대로)
    async function arrange(body = {}) {
        const config = supply.store.config(), order = body.order, themes = body.themes;
        const current = new Set(config.stocks.map(stock => stock.code));
        if (!Array.isArray(order) || order.length !== current.size || new Set(order).size !== order.length || order.some(code => !current.has(code))) {
            if (body.revision !== config.revision) throw failure('다른 창에서 종목이 변경되었습니다. 다시 불러온 뒤 옮기세요.', 409);
            throw failure('이 창에서는 종목을 추가하거나 뺄 수 없습니다.');
        }
        await supply.configure(order, body.revision, undefined, themes);
        return overview();
    }
    // ---- 창 연결
    const launches = new Map(), grants = new Map();
    const newToken = () => crypto.randomBytes(32).toString('hex');
    const expired = '멀티 트래킹 창 연결이 끝났습니다(서버 재시작 등). 메인 화면에서 멀티 트래킹 버튼을 다시 누르세요.';
    const tidy = () => { const t = now(); for (const map of [launches, grants]) for (const [key, value] of map) if (value.expiresAt <= t) map.delete(key); };
    const exchangePath = '/multi-tracking/window-exchange';
    const windowPaths = ['/multi-tracking/overview', '/multi-tracking/data', '/multi-tracking/arrange', '/multi-tracking/settings', '/multi-tracking/day-ma', '/multi-tracking/chart-overview', '/multi-tracking/chart-view', '/multi-tracking/chart-hide', '/multi-tracking/chart-manual', '/multi-tracking/chart-theme', '/multi-tracking/chart-alert-ack', '/multi-tracking/stock-search', '/market-alerts', '/market-alerts/acknowledge']; // 창 토큰으로 쓸 수 있는 곳
    const handles = req => (req.path === exchangePath && !!req.headers['x-mt-launch']) || (!!req.headers['x-mt-token'] && windowPaths.includes(req.path));
    function authorize(req, res, next) {
        if (req.path === exchangePath) {
            if (req.method !== 'POST') return res.status(405).json({ error: '잘못된 요청' });
            const launch = launches.get(String(req.headers['x-mt-launch']));
            if (!launch || launch.used || launch.openBy <= now() || !session({ headers: { cookie: launch.cookie } })) {
                return res.status(401).json({ error: launch?.used ? '이미 쓴 연결입니다. 메인 화면에서 멀티 트래킹 버튼을 다시 누르세요.' : expired });
            }
            const token = newToken();
            grants.set(token, { cookie: launch.cookie, expiresAt: now() + GRANT_MS });
            launch.used = true; launch.grant = token;
            return res.set('Cache-Control', 'no-store').json({ token });
        }
        const token = String(req.headers['x-mt-token']), grant = grants.get(token);
        const user = grant && grant.expiresAt > now() && session({ headers: { cookie: grant.cookie } });
        if (!user) { grants.delete(token); return res.status(401).json({ error: expired }); }
        req.authUser = user; next();
    }
    function mount(app) {
        const route = handler => async (req, res) => {
            res.set('Cache-Control', 'no-store');
            try { await handler(req, res); }
            catch (error) {
                if (!error.status) log(`[멀티 트래킹] ${req.path} 실패: ${error.message}`);
                res.status(error.status || 500).json({ success: false, error: error.status ? error.message : '멀티 트래킹 조회에 실패했습니다.' });
            }
        };
        app.post('/api/multi-tracking/window', route((req, res) => {
            tidy();
            if (launches.size >= 200) throw failure('멀티 트래킹 창 연결 한도', 429);
            const token = newToken();
            launches.set(token, { cookie: req.headers.cookie, email: req.authUser.email, openBy: now() + LAUNCH_MS, expiresAt: now() + GRANT_MS, used: false, grant: '' });
            res.json({ token });
        }));
        app.post('/api/multi-tracking/window-status', route((req, res) => {
            const launch = launches.get(String(req.body?.token || ''));
            res.json({ connected: !!(launch && launch.email === req.authUser.email && launch.used && grants.has(launch.grant)) });
        }));
        app.get('/api/multi-tracking/settings', route((req, res) => res.json({ success: true, settings: settings() })));
        app.post('/api/multi-tracking/settings', route((req, res) => { saveSettings(req.body?.settings); res.json({ success: true }); }));
        app.get('/api/multi-tracking/day-ma', route((req, res) => res.json(dayMa(req.query))));
        app.get('/api/multi-tracking/overview', route((req, res) => res.json(overview())));
        app.get('/api/multi-tracking/data', route(async (req, res) => res.json(await data(req.query))));
        app.post('/api/multi-tracking/arrange', route(async (req, res) => res.json(await arrange(req.body))));
        // 멀티 차트 창(2026-12-27)
        app.get('/api/multi-tracking/chart-overview', route(async (req, res) => res.json(await chartOverview())));
        app.get('/api/multi-tracking/chart-view', route((req, res) => { if (!breakout) throw failure('멀티 차트를 쓸 수 없습니다.', 404); res.json({ success: true, ...breakout.view() }); }));
        app.put('/api/multi-tracking/chart-view', route((req, res) => { if (!breakout) throw failure('멀티 차트를 쓸 수 없습니다.', 404); res.json({ success: true, ...(req.body?.candle != null && breakout.setCandle ? breakout.setCandle(req.body.candle) : breakout.setDate(req.body?.date)) }); }));
        app.put('/api/multi-tracking/chart-theme', route((req, res) => { if (!breakout?.setTheme) throw failure('멀티 차트를 쓸 수 없습니다.', 404); res.json({ success: true, ...breakout.setTheme(String(req.body?.code || ''), String(req.body?.theme ?? '')) }); }));
        app.post('/api/multi-tracking/chart-alert-ack', route((req, res) => { if (!breakout?.ack) throw failure('멀티 차트를 쓸 수 없습니다.', 404); const code = String(req.body?.code || ''); if (!/^[0-9A-Za-z]{6}$/.test(code)) throw failure('종목코드가 올바르지 않습니다.', 400); res.json({ success: true, cleared: !!breakout.ack(code) }); })); // 새로 잡힌 종목을 눌러 확인(2026-12-29): 전고 돌파 표도 같이 멈춘다
        app.post('/api/multi-tracking/chart-hide', route((req, res) => { if (!breakout) throw failure('멀티 차트를 쓸 수 없습니다.', 404); res.json({ success: true, ...breakout.hide(String(req.body?.code || '')) }); }));
        app.post('/api/multi-tracking/chart-manual', route((req, res) => {
            if (!breakout) throw failure('멀티 차트를 쓸 수 없습니다.', 404);
            const code = String(req.body?.code || ''), remove = req.body?.remove === true;
            res.json({ success: true, ...(remove ? breakout.removeManual(code) : breakout.addManual(code, req.body?.name)) });
        }));
        app.get('/api/multi-tracking/stock-search', route(async (req, res) => { if (!searchStocks) throw failure('종목 검색을 쓸 수 없습니다.', 404); res.json({ success: true, stocks: await searchStocks(String(req.query.q || '')) }); }));
    }
    return { setRank, overview, chartOverview, data, arrange, settings, handles, authorize, mount };
}

module.exports = { createMultiTracking, LAUNCH_MS };
