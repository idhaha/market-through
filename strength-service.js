'use strict';
// 체결강도 카드(트레이딩 탭). 키움 REST만 쓴다(2026-12-07 사용자 결정: 한투 → 키움, 기본 앱키. docs/STRENGTH_CHART.md).
// 2026-12-08: 키움 0178 화면처럼 08:00부터 보이게 통합(KRX+NXT, '_AL' 코드) 08:00~20:00으로 바꿨다. NXT 비대상 종목의 '_AL'은 KRX 값과 같다.
//  - 일봉: ka10047(체결강도추이일별). 한 번에 60거래일, 날짜 입력이 없어 next-key로 과거를 이어 받는다.
//  - 분봉: ka10046(체결강도추이시간별)의 cntr_str(당일 누적). 한 번에 60분, next-key로 08:00까지. 가장 최근 거래일만 주고
//    행에 날짜가 없다. 그래서 08:00~20:00 행만 쓰고, 파일로 두기 전에 ka10047의 최신 날짜가 그 거래일인지 확인한다.
//    저장 파일의 exchange가 'AL'이 아니면 예전 KRX 정규장 자료다. 지난날은 그대로 보여 주고, 지금 거래일 것은 다시 받아 바꾼다.
//  - 장중 등록 종목: ka10095 한 번(최대 100종목)으로 매분 받는다(tick).
//  - 그날 받은 값은 <저장 폴더>-live/<날짜>/<종목>.jsonl에 덧붙여 둔다(2026-12-08 사용자 요청: 다른 종목을 보다가 돌아와도,
//    서버를 다시 켜도 바로 보이게). 마감 뒤 확정 파일은 ka10046으로 08:00까지 받은 값만 쓴다.
//  - 호출은 axios 기본 인스턴스를 거쳐 키움 관문(kiwoom-gate.js: api-id별 초당 4건 · 앱키 전체 12건)을 지난다.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');

const URL = 'https://api.kiwoom.com/api/dostk/';
const { tradeState } = require('./quote-trade');
const CODE = /^[0-9A-Za-z]{6}$/;
const DAY_RE = /^\d{8}$/;
const OPEN = 480, CLOSE = 1200;                // 통합 거래 시간 08:00~20:00(분)
const EXCHANGE = 'AL';                          // 통합(KRX+NXT)
const brokerCode = code => `${code}_${EXCHANGE}`;
const MAX_STATES = 100, KEEP_DAYS = 400, DAY_PAGE = 60, MAX_PAGES = 30, BATCH = 100;
const num = value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const abs = value => { const n = num(value); return n == null ? null : Math.abs(n); };
const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const kstMinutes = t => { const d = new Date(t + 9 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const compact = day => day.replaceAll('-', '');
const dashed = day => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
const minutesOf = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));
const dayBefore = day => compact(kstDay(Date.parse(dashed(day) + 'T00:00:00+09:00') - 86400000));
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const weekend = day => [0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());

function createStrengthService({ http, getToken, directory, now = Date.now, openDate = () => null, store = true, log = () => {},
    pause = ms => new Promise(resolve => setTimeout(resolve, ms)), pageGapMs = 250, collectGapMs = 1000, liveTtl = 8000, dayTtl = 20000,
    keepForever = () => false, onQuotes = () => {} } = {}) {
    const liveDirectory = directory + '-live';
    // ---- 키움 호출. 한도 초과(1700 · 1701)는 다시 부르지 않는다(재시도가 한도를 더 쓴다). 통신 실패 · 토큰 거부(8005)만 한 번 더.
    async function post(endpoint, api, body, next = '') {
        const call = async () => http.post(URL + endpoint, body, { timeout: 10000, headers: { Authorization: 'Bearer ' + await getToken(),
            'Content-Type': 'application/json;charset=UTF-8', 'api-id': api, 'cont-yn': next ? 'Y' : 'N', 'next-key': next } });
        let response;
        try { response = await call(); } catch (error) {
            if (error.response || error.brokerCallsOff) throw error;
            await pause(1000); response = await call();
        }
        if (/\[8005\s*:/.test(String(response.data?.return_msg || ''))) { await pause(500); response = await call(); }
        if (response.data?.return_code != null && Number(response.data.return_code) !== 0)
            throw failure(`${api} ${String(response.data.return_msg || '조회 실패').slice(0, 80)}`, 502);
        const more = String(response.headers?.['cont-yn'] || '').toUpperCase() === 'Y';
        return { data: response.data || {}, next: more ? String(response.headers?.['next-key'] || '') : '' };
    }
    async function dailyPage(code, next = '') {
        const page = await post('mrkcond', 'ka10047', { stk_cd: brokerCode(code) }, next);
        const rows = (Array.isArray(page.data.cntr_str_daly) ? page.data.cntr_str_daly : [])
            .map(row => ({ day: String(row.dt || ''), value: num(row.cntr_str), volume: abs(row.acc_trde_qty) }))
            .filter(row => DAY_RE.test(row.day));
        return { rows, next: page.next };
    }
    // ---- 일봉: 종목별로 받은 날을 모아 두고, 커서보다 과거가 필요하면 next-key로 이어 받는다.
    const daySets = new Map();
    function daySet(code) {
        let set = daySets.get(code);
        if (!set || set.date !== kstDay(now())) { set = { date: kstDay(now()), rows: new Map(), next: '', started: false, at: 0, job: null }; daySets.set(code, set); }
        while (daySets.size > MAX_STATES) daySets.delete(daySets.keys().next().value);
        return set;
    }
    async function fillDays(set, code, to) {
        const today = compact(kstDay(now()));
        if (!set.started || to === today && now() - set.at >= dayTtl) {
            const page = await dailyPage(code);
            for (const row of page.rows) set.rows.set(row.day, row);
            if (!set.started) { set.next = page.next; set.started = true; }
            set.at = now();
        }
        for (let i = 0; i < MAX_PAGES && set.next && [...set.rows.keys()].filter(day => day <= to).length < DAY_PAGE; i++) {
            await pause(pageGapMs);
            const page = await dailyPage(code, set.next);
            for (const row of page.rows) set.rows.set(row.day, row);
            set.next = page.next && page.next !== set.next && page.rows.length ? page.next : '';
        }
    }
    async function queryDay(code, cursor) {
        const today = compact(kstDay(now())), to = cursor || today, set = daySet(code);
        // 같은 종목의 조회는 차례로 한다(next-key를 겹쳐 쓰지 않게).
        const job = (set.job || Promise.resolve()).catch(() => {}).then(() => fillDays(set, code, to));
        set.job = job;
        await job;
        const older = [...set.rows.keys()].filter(day => day <= to).sort(), picked = older.slice(-DAY_PAGE);
        const more = picked.length > 0 && (older.length > picked.length || !!set.next);
        return { success: true, mode: 'day', code, points: picked.map(day => ({ time: day, value: set.rows.get(day).value })),
            has_more: more, cursor: more ? dayBefore(picked[0]) : null, warnings: [], source: '키움', basis: '키움 일별 체결강도(통합)' };
    }
    // ---- 분봉: 저장 파일
    const fileFor = (code, day) => path.join(directory, code, `${day}.json.gz`);
    function listDays(code) {
        try { return fs.readdirSync(path.join(directory, code)).map(name => name.match(/^(\d{4}-\d{2}-\d{2})\.json\.gz$/)?.[1]).filter(Boolean).sort(); } catch { return []; }
    }
    function readFile(code, day) {
        try {
            const value = JSON.parse(zlib.gunzipSync(fs.readFileSync(fileFor(code, day))).toString('utf8'));
            return Array.isArray(value?.points) ? { points: value.points, combined: value.exchange === EXCHANGE } : null;
        } catch { return null; }
    }
    function writeFile(code, day, points) {
        if (!store) return false;
        const target = fileFor(code, day), body = JSON.stringify({ code, day, exchange: EXCHANGE, savedAt: now(), points });
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`; fs.writeFileSync(temp, zlib.gzipSync(body));
            // 압축본이 원본과 같은지 확인한 뒤 바꿔 둔다(차트 자료 저장 정책).
            if (zlib.gunzipSync(fs.readFileSync(temp)).toString('utf8') !== body) { fs.rmSync(temp, { force: true }); return false; }
            fs.renameSync(temp, target);
            const limit = kstDay(now() - KEEP_DAYS * 86400000);
            if (!keepForever(code)) for (const old of listDays(code)) if (old < limit) fs.rmSync(fileFor(code, old), { force: true }); // 계속 저장 종목은 지우지 않는다
            return true;
        } catch (error) { log(`[체결강도] 저장 실패 ${code} ${day}: ${error.message}`); return false; }
    }
    // ---- 분봉: 한 거래일
    // 지금 키움이 분 자료를 주는 거래일: 장이 열린 날 08:00부터는 오늘, 그 전이나 휴장일에는 가장 가까운 지난 거래일.
    function sessionDay() {
        const t = now(), today = kstDay(t);
        if (kstMinutes(t) >= OPEN && openDate(today) !== false) return today;
        for (let i = 1; i <= 14; i++) { const day = kstDay(t - i * 86400000); if (openDate(day) !== false) return day; }
        return today;
    }
    const liveNow = day => day === kstDay(now()) && kstMinutes(now()) >= OPEN && kstMinutes(now()) <= CLOSE + 1;
    const sorted = map => [...map.values()].sort((a, b) => a.time.localeCompare(b.time));
    // covered: ka10046으로 08:00부터 빈틈없이 받은 마지막 분. polled: 매분 조회(ka10095)까지 쳐서 빈틈없는 마지막 분.
    const newState = (code, day) => ({ code, day, points: new Map(), covered: 0, polled: 0, fetchedAt: 0, complete: false, saved: false, job: null, error: '' });
    // ---- 그날 값 파일: 한 줄에 ['x'(ka10046) · 'p'(ka10095), time, value, price, volume] 또는 ['c' · 's', 분](covered · polled).
    // 이름에 거래소를 붙인다(2026-12-08): 같은 날 먼저 쌓인 KRX 값(<종목>.jsonl)은 읽지 않아 섞이지 않는다.
    const liveFile = (code, day) => path.join(liveDirectory, day, brokerCode(code) + '.jsonl');
    function loadLive(state) {
        let text;
        try { text = fs.readFileSync(liveFile(state.code, state.day), 'utf8'); } catch { return; }
        for (const line of text.split('\n')) {
            let row; try { row = JSON.parse(line); } catch { continue; } // 쓰다 끊긴 줄은 건너뛴다
            if (!Array.isArray(row)) continue;
            const [kind, time, value, price, volume] = row;
            if (kind === 'c') state.covered = Math.max(state.covered, time);
            else if (kind === 's') state.polled = Math.max(state.polled, time);
            else state.points.set(time, { time, value, price, volume });
        }
    }
    function appendLive(state, rows) {
        if (!store || !rows.length) return;
        try {
            const folder = path.join(liveDirectory, state.day);
            if (!fs.existsSync(folder)) {
                fs.mkdirSync(folder, { recursive: true });
                // 지난날의 그날 값 파일은 지운다(확정 파일은 따로 있다).
                for (const name of fs.readdirSync(liveDirectory)) if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(name) && name < state.day) fs.rmSync(path.join(liveDirectory, name), { recursive: true, force: true });
            }
            fs.appendFileSync(liveFile(state.code, state.day), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
        } catch (error) { log(`[체결강도] 장중 저장 실패 ${state.code} ${state.day}: ${error.message}`); }
    }
    // 값이 달라진 점만 담고 파일에 덧붙일 줄을 돌려준다.
    function put(state, kind, point) {
        const old = state.points.get(point.time);
        if (old && old.value === point.value && old.volume === point.volume && old.price === point.price) return null;
        state.points.set(point.time, point);
        return [kind, point.time, point.value, point.price, point.volume];
    }
    const states = new Map();
    function stateFor(code, day) {
        let state = states.get(code);
        if (state && state.day === day) { states.delete(code); states.set(code, state); return state; }
        state = newState(code, day);
        const saved = readFile(code, day);
        if (saved?.combined) { for (const point of saved.points) state.points.set(point.time, point); state.complete = true; state.saved = true; }
        else if (store) loadLive(state);
        states.delete(code); states.set(code, state);
        while (states.size > MAX_STATES) states.delete(states.keys().next().value);
        return state;
    }
    // 최신 쪽부터 이미 받은 분(없으면 08:00)까지 ka10046을 이어 받는다. 08:00~20:00 행만 담는다.
    async function refresh(state, { gap = pageGapMs, abort = () => false, gapFirst = false } = {}) {
        const startedAt = now(), exact = state.covered || OPEN, changed = [];
        // 장중에는 매분 조회로 이어진 데까지만 다시 받으면 된다(돌아왔을 때 빠르게). 마감 뒤에는 ka10046으로 빈틈없이 받는다.
        const target = liveNow(state.day) ? Math.max(exact, state.polled) : exact;
        let next = '', newest = 0;
        for (let page = 0; page < MAX_PAGES; page++) {
            if (page || gapFirst) await pause(gap);
            if (abort()) return false;
            const result = await post('mrkcond', 'ka10046', { stk_cd: brokerCode(state.code) }, next);
            const rows = Array.isArray(result.data.cntr_str_tm) ? result.data.cntr_str_tm : [];
            let oldest = Infinity;
            for (const row of rows) {
                const hhmm = String(row.cntr_tm || '').slice(0, 4), minute = minutesOf(hhmm), value = num(row.cntr_str);
                if (hhmm.length !== 4) continue;
                oldest = Math.min(oldest, minute);
                if (minute < OPEN || minute > CLOSE || value == null) continue;
                // 장중에는 지금 시각보다 뒤의 행을 받지 않는다(전날 자료가 남아 있는 경우).
                if (liveNow(state.day) && minute > kstMinutes(startedAt)) continue;
                const time = compact(state.day) + hhmm + '00';
                const line = put(state, 'x', { time, value, price: abs(row.cur_prc), volume: abs(row.acc_trde_qty) });
                if (line) changed.push(line);
                newest = Math.max(newest, minute);
            }
            if (!rows.length || oldest <= target || !result.next || result.next === next) {
                // 08:00부터 이어진 범위는 이번에 거기까지 내려갔을 때만 늘린다.
                if ((oldest <= exact || !result.next) && newest > state.covered) { state.covered = newest; changed.push(['c', newest]); }
                state.fetchedAt = startedAt; appendLive(state, changed); return true;
            }
            next = result.next;
        }
        throw failure('분봉 연속조회가 끝나지 않았습니다.', 502);
    }
    // 장이 끝난 뒤 한 번 더 받은 자료인지(20:01 이후, 또는 다른 날).
    const afterClose = state => state.fetchedAt > 0 && (kstDay(state.fetchedAt) > state.day || kstDay(state.fetchedAt) === state.day && kstMinutes(state.fetchedAt) > CLOSE);
    // 파일로 두기 전 날짜 확인: ka10046 행에는 날짜가 없다. ka10047의 최신 날짜가 그 거래일이어야 한다.
    async function sameDay(state) {
        const { rows } = await dailyPage(state.code);
        const latest = rows.reduce((found, row) => !found || row.day > found.day ? row : found, null);
        return !!latest && latest.day === compact(state.day) && latest.volume > 0;
    }
    // 날짜 확인이 실패하면 complete로 두지 않아 다음 조회에서 다시 한다.
    async function settle(state, gap = pageGapMs) {
        if (state.saved || liveNow(state.day) || !afterClose(state)) return;
        if (store && state.points.size) {
            await pause(gap);
            if (await sameDay(state)) state.saved = writeFile(state.code, state.day, sorted(state.points));
        }
        state.complete = true;
    }
    // ---- 장중 등록 종목: ka10095 한 번으로 매분 받아 그날 값에 담는다.
    const live = { minute: '', job: null };
    async function poll(codes) {
        const today = kstDay(now()), current = kstMinutes(now());
        const list = [...new Set(codes)].filter(code => CODE.test(code));
        let received = 0;
        for (let i = 0; i < list.length; i += BATCH) {
            if (i) await pause(pageGapMs);
            const { data } = await post('stkinfo', 'ka10095', { stk_cd: list.slice(i, i + BATCH).map(brokerCode).join('|') });
            // 같은 응답을 전고 돌파 표의 분 기록(watchlist-minutes.js)에도 건넨다: 등록 종목은 새로 부르지 않는다(2026-12-29).
            try { onQuotes(Array.isArray(data.atn_stk_infr) ? data.atn_stk_infr : []); } catch (error) { log(`[체결강도] 분 기록 전달 실패: ${String(error.message).slice(0, 60)}`); }
            for (const row of Array.isArray(data.atn_stk_infr) ? data.atn_stk_infr : []) {
                const code = String(row.stk_cd || '').slice(0, 6), hhmm = String(row.cntr_tm || '').slice(0, 4), minute = minutesOf(hhmm), value = num(row.cntr_str);
                // 오늘 거래된 값인지는 quote-trade.js 한 곳에서 가린다(2026-12-28): 날짜가 어제 이전이면 건너뛰고, 거래량이 0보다 클 때만 저장한다.
                const trade = tradeState({ volume: row.trde_qty, dt: row.dt, today: compact(today) });
                if (!CODE.test(code) || trade === 'stale' || current < OPEN) continue;
                const state = stateFor(code, today), changed = [];
                if (state.complete) continue;
                // 앞 분까지 이어져 있었으면 이번 분까지 이어진 것으로 본다(거래가 없는 분도 빈틈이 아니다).
                const through = Math.min(current, CLOSE);
                if (Math.max(state.polled, state.covered, OPEN - 1) >= current - 1 && through > state.polled) { state.polled = through; changed.push(['s', through]); }
                if (hhmm.length === 4 && minute >= OPEN && minute <= CLOSE && minute <= current && value != null && trade === 'traded') {
                    const line = put(state, 'p', { time: compact(today) + hhmm + '00', value, price: abs(row.cur_prc), volume: abs(row.trde_qty) });
                    if (line) changed.push(line);
                    received++;
                }
                appendLive(state, changed);
            }
        }
        return received;
    }
    // 서버가 몇 초마다 부른다. 거래일 08:00~20:01에 분마다 한 번, 분 끝 무렵(50초 뒤)에 받는다.
    function tick(codes) {
        const t = now(), today = kstDay(t), minute = kstMinutes(t), key = today + ':' + minute;
        if (weekend(today) || openDate(today) === false || minute < OPEN || minute > CLOSE + 1) return Promise.resolve(false);
        if (new Date(t).getUTCSeconds() < 50 || live.minute === key || live.job) return Promise.resolve(false);
        live.minute = key;
        const list = codes();
        if (!list.length) return Promise.resolve(false);
        live.job = poll(list).then(() => true).catch(error => { log(`[체결강도] 등록 종목 조회 실패: ${String(error.message).slice(0, 80)}`); return false; })
            .finally(() => { live.job = null; });
        return live.job;
    }
    async function queryMinute(code, cursor) {
        const warnings = [], liveDay = sessionDay(), basis = { source: '키움', basis: '당일 누적 체결강도(통합)' };
        // cursor = 그 날짜 또는 그 앞에서 가장 가까운 저장일(과거 구간 보기가 구간 끝 날짜로 바로 갈 때도 쓴다). 지금 거래일 이후면 오늘 흐름을 그대로 답한다.
        if (cursor && dashed(cursor) < liveDay) {
            const saved = listDays(code).filter(item => item <= dashed(cursor)), day = saved.at(-1) || dashed(cursor), record = saved.length ? readFile(code, day) : null, points = record?.points;
            const older = saved.slice(0, -1);
            return { success: true, mode: 'minute', code, day, points: points || [], has_more: older.length > 0, cursor: older.length ? compact(older.at(-1)) : null,
                warnings: points ? [] : ['저장된 분봉이 없습니다.'], pending: false, ...basis, ...(record && !record.combined ? { basis: '당일 누적 체결강도(KRX 정규장 · 2026-12-07까지 저장분)' } : {}) };
        }
        const day = liveDay, state = stateFor(code, day);
        if (!state.complete) {
            if (!state.job) {
                // 마감 뒤 자료를 이미 받았으면 다시 받지 않고 저장 판정만 한다(15:31에 받은 자료는 15:32 뒤에 저장된다).
                const fetch = liveNow(day) ? now() - state.fetchedAt >= liveTtl : !afterClose(state);
                state.job = (fetch ? refresh(state) : Promise.resolve()).then(() => settle(state)).then(() => { state.error = ''; })
                    .catch(error => { state.error = error.message; }).finally(() => { state.job = null; });
            }
            if (state.job) await state.job;
            if (state.error) warnings.push(`분봉 조회 실패: ${state.error}`.slice(0, 90));
        }
        const older = listDays(code).filter(item => item < day);
        return { success: true, mode: 'minute', code, day, points: sorted(state.points), has_more: older.length > 0, cursor: older.length ? compact(older.at(-1)) : null,
            warnings, pending: false, ...basis };
    }
    async function query(input = {}) {
        const { code, mode = 'day' } = input, cursor = input.cursor ? String(input.cursor) : '';
        if (!CODE.test(String(code || '')) || !['day', 'minute'].includes(mode) || cursor && !DAY_RE.test(cursor)) throw failure('잘못된 체결강도 조회 조건입니다.');
        return mode === 'day' ? queryDay(code, cursor) : queryMinute(code, cursor);
    }
    // 야간 수집(supply-collect.js): 화면을 열지 않아도 지금 키움이 주는 거래일의 분봉을 파일로 만든다. 호출 사이는 1초 이상.
    // 'saved' · 'exists' · 'empty'(그날 값 없음) · 'failed' · 'aborted'(시간대나 거래일이 바뀜) · 'off'(저장 끔)
    async function collect(code, day, abort = () => false) {
        if (!store) return 'off';
        if (readFile(code, day)?.combined) return 'exists';
        const gone = () => abort() || sessionDay() !== day || liveNow(day);
        if (gone()) return 'aborted';
        const state = newState(code, day);
        try {
            if (!await refresh(state, { gap: collectGapMs, abort: gone, gapFirst: true }) || gone()) return 'aborted';
            if (!state.points.size) return 'empty';
            await settle(state, collectGapMs);
        } catch (error) { log(`[체결강도] 수집 실패 ${code} ${day}: ${String(error.message).slice(0, 80)}`); return 'failed'; }
        if (state.saved) return 'saved';
        return state.complete ? 'empty' : 'failed';
    }
    // 파일만 읽는다(멀티 트래킹 창, 2026-12-08): 확정 파일, 없으면 그날 값 파일. 증권사를 부르지 않고 states(카드 상태)도 건드리지 않는다.
    function stored(code, day) {
        if (!CODE.test(String(code || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return [];
        const saved = readFile(code, day);
        if (saved) return saved.points;
        const state = newState(code, day);
        loadLive(state);
        return sorted(state.points);
    }
    function stop() { states.clear(); daySets.clear(); }
    return { query, collect, tick, poll, stop, sessionDay, listDays, stored, _states: states };
}

module.exports = { createStrengthService };
