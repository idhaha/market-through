'use strict';
// 멀티 트래킹 독립창(2026-12-08, docs/MULTI_TRACKING_POLICY.md). 로그인한 사용자 누구나 쓴다(로그인 확인은 server.js의 /api 인증이 한다).
// 이 모듈은 증권사를 부르지 않는다. 다른 카드와 정기 수집이 이미 저장한 파일만 읽는다.
//  - 순위: /api/stock · /api/transaction_rank가 받은 마지막 결과를 메모리에 남겨 두고 읽는다(setRank).
//  - 가격: 오늘은 체결강도 파일의 분 현재가(선), 지난날은 kiwoom-minute 1분봉(캔들). 캔들 파일이 아직 없는 지난날은 체결강도 현재가 선.
//  - 체결강도: strength-service의 stored()(파일만). 수급: 한투 저장소의 분봉 조회(파일만).
//  - 테마 · 순서 변경은 종목추가 창과 같은 등록 목록을 바꾼다. 종목 추가 · 삭제는 막는다.
// 창 연결은 주문창과 같은 두 단계 토큰이다(여는 토큰 5분 · 한 번 → 창 토큰 24시간, 서버 메모리).
const crypto = require('node:crypto');

const LAUNCH_MS = 5 * 60000, GRANT_MS = 86400000;
const RANK_ROWS = 20, MAX_CODES = 20, OPEN = 480, CLOSE = 1200;
const CODE = /^[0-9A-Za-z]{6}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const kstMinute = t => { const d = new Date(t + 9 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const inSession = minute => minute >= OPEN && minute <= CLOSE;
const clockMinute = text => Number(text.slice(8, 10)) * 60 + Number(text.slice(10, 12)); // YYYYMMDDHHmmss
const price = value => { const n = Math.abs(Number(String(value ?? '').replace(/[+,]/g, ''))); return Number.isFinite(n) && n > 0 ? n : null; };
const rankCode = value => { const text = String(value || '').replace(/_(AL|NX)$/i, '').replace(/[^0-9A-Za-z]/g, ''); return text.length === 7 && text.startsWith('A') ? text.slice(1) : text; };

function createMultiTracking({ supply, supplyMinute, supplyDays, strength, minuteStore, openDate = () => null, openDelays = () => ({}),
    session, now = Date.now, log = () => {} }) {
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
    function overview() {
        const config = supply.store.config(), today = kstDay(now()), minute = kstMinute(now());
        const registered = new Set(config.stocks.map(stock => stock.code));
        const items = rankItems(registered);
        const codes = [...new Set([...registered, ...items.map(item => item.code)])];
        const dates = savedDates(codes, today), trading = openDay(today), sessionDay = shownDay(codes, today, minute);
        return { success: true, today, sessionDay, minute, trading, live: trading && minute >= OPEN && minute <= CLOSE + 1,
            revision: config.revision,
            stocks: config.stocks.map(stock => ({ code: stock.code, name: stock.name, theme: stock.theme || '', keep: !!stock.keep })),
            rank: { turnoverAt: ranks.turnover?.at || null, viewsAt: ranks.views?.at || null, items },
            dates, openDelays: openDelays([...dates, sessionDay, today]) };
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
    async function stockDay(code, day, since) {
        const today = kstDay(now()), from = row => row[0] >= since;
        const strong = strengthRows(code, day);
        const candles = day < today ? candleRows(code, day) : [];
        const line = strong.filter(point => point.price != null).map(point => [point.minute, point.price]);
        return {
            price: candles.length ? { type: 'candle', rows: candles.filter(from) } : { type: 'line', rows: line.filter(from) },
            strength: strong.filter(point => Number.isFinite(point.value)).map(point => [point.minute, point.value]).filter(from),
            supply: (await supplyRows(code, day)).filter(from)
        };
    }
    async function data(input = {}) {
        const day = String(input.date || ''), since = Number(input.since || 0);
        const codes = [...new Set(String(input.codes || '').split(',').filter(Boolean))];
        if (!DAY.test(day) || day > kstDay(now()) || !codes.length || codes.length > MAX_CODES || codes.some(code => !CODE.test(code)) || !Number.isFinite(since))
            throw failure('잘못된 멀티 트래킹 조회 조건입니다.');
        const stocks = {};
        for (const code of codes) {
            stocks[code] = await stockDay(code, day, since);
            await new Promise(resolve => setImmediate(resolve)); // 파일 읽기가 이어져도 다른 요청 · 주문 감시가 밀리지 않게
        }
        return { success: true, date: day, since, stocks };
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
    const windowPaths = ['/multi-tracking/overview', '/multi-tracking/data', '/multi-tracking/arrange']; // 창 토큰으로 쓸 수 있는 곳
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
        app.get('/api/multi-tracking/overview', route((req, res) => res.json(overview())));
        app.get('/api/multi-tracking/data', route(async (req, res) => res.json(await data(req.query))));
        app.post('/api/multi-tracking/arrange', route(async (req, res) => res.json(await arrange(req.body))));
    }
    return { setRank, overview, data, arrange, handles, authorize, mount };
}

module.exports = { createMultiTracking, LAUNCH_MS };
