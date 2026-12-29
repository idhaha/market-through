const crypto = require('crypto');
const fs = require('node:fs'), path = require('node:path');
const { completeDay } = require('./kiwoom-minute-store');

const MINUTE_SCOPES = [1, 3, 5, 10, 15, 30, 45, 60];
const INDEX_SCOPES = [1, 3, 5, 10, 30];
const TTL = 30 * 60 * 1000;

function integer(value) {
    const text = String(value ?? '').replace(/,/g, '').trim();
    return /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
}

function dailyTurnover(row) {
    const million = integer(row.trde_prica);
    return { million, value: Number.isFinite(million) && million >= 0 ? million * 1000000 : null };
}

function barKey(row, mode, interval) {
    const time = String(mode === 'day' ? row.dt : row.cntr_tm || '');
    if (mode === 'day') return /^\d{8}$/.test(time) ? time : null;
    if (!/^\d{14}$/.test(time)) return null;
    const minutes = Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12));
    if (minutes < 480 || minutes >= 1440 || Number(time.slice(10, 12)) > 59) return null;
    // Preserve the integrated-market session from 08:00; absent index bars leave the ratio null.
    const bucket = 480 + Math.floor((minutes - 480) / interval) * interval;
    return time.slice(0, 8) + String(Math.floor(bucket / 60)).padStart(2, '0') + String(bucket % 60).padStart(2, '0') + '00';
}

function previousClose(row, price) {
    const difference = integer(row.pred_pre);
    if (!Number.isFinite(price) || !Number.isFinite(difference)) return null;
    const sign = String(row.pred_pre_sig ?? '');
    const raw = String(row.pred_pre ?? '').trim();
    let signed;
    if (['1','2'].includes(sign)) signed = Math.abs(difference);
    else if (['4','5'].includes(sign)) signed = -Math.abs(difference);
    else if (sign === '3' || difference === 0) signed = 0;
    else if (/^[+-]/.test(raw)) signed = difference;
    else return null;
    const close = price - signed;
    return close > 0 ? close : null;
}

function aggregateBars(rows, mode, interval) {
    const groups = new Map();
    for (const row of [...rows.values()].sort((a, b) => String(a.cntr_tm || a.dt).localeCompare(String(b.cntr_tm || b.dt)))) {
        const key = barKey(row, mode, interval);
        if (!key) continue;
        const price = Math.abs(integer(row.cur_prc));
        const volume = integer(row.trde_qty);
        const previousCandle = groups.get(key);
        const open = Math.abs(integer(row.open_pric));
        const high = Math.abs(integer(row.high_pric));
        const low = Math.abs(integer(row.low_pric));
        const candle = {
            previousClose: previousClose(row, price),
            open: mode === 'day' ? open : previousCandle?.open ?? open,
            high: previousCandle && mode !== 'day' ? Math.max(previousCandle.high, high) : high,
            low: previousCandle && mode !== 'day' ? Math.min(previousCandle.low, low) : low
        };
        if (mode === 'day') {
            const reported = dailyTurnover(row), turnoverMillion = reported.million;
            groups.set(key, { ...candle, price, volume, turnoverMillion, turnover: reported.value,
                valid: reported.value !== null });
            continue;
        }
        const previous = groups.get(key);
        groups.set(key, {
            ...candle, price,
            volume: (previous?.volume || 0) + volume,
            valid: Number.isFinite(price) && Number.isFinite(volume) && volume >= 0 && previous?.valid !== false
        });
    }
    return groups;
}

function calculatePoints(stockRows, marketRows, mode, interval) {
    const stocks = aggregateBars(stockRows, mode, interval);
    const markets = aggregateBars(marketRows, mode, interval);
    const ordered = [...stocks.entries()].sort(([a], [b]) => a.localeCompare(b));
    return ordered.map(([time, stock], index) => {
        const priorClose = stock.previousClose ?? (mode === 'day' && index > 0 ? ordered[index - 1][1].price : null);
        const market = markets.get(time);
        const numerator = mode === 'day' ? stock.turnover : stock.price * stock.volume;
        // User-specified minute estimate: index / 100 and volume * 10,000.
        // Daily bars continue to use the API's actual reported turnover.
        const denominator = mode === 'day' ? market?.turnover : (market?.price / 100) * (market?.volume * 10000);
        return {
            time,
            stock_turnover: stock.valid && Number.isFinite(numerator) ? numerator : null,
            market_turnover: market?.valid && Number.isFinite(denominator) ? denominator : null,
            stock_turnover_million: mode === 'day' && stock.valid ? stock.turnoverMillion : null,
            market_turnover_million: mode === 'day' && market?.valid ? market.turnoverMillion : null,
            stock_previous_close: Number.isFinite(priorClose) && priorClose > 0 ? priorClose : null,
            stock_change_rate: Number.isFinite(priorClose) && priorClose > 0 && Number.isFinite(stock.price)
                ? (stock.price / priorClose - 1) * 100 : null,
            stock_open: Number.isFinite(stock.open) ? stock.open : null,
            stock_high: Number.isFinite(stock.high) ? stock.high : null,
            stock_low: Number.isFinite(stock.low) ? stock.low : null,
            stock_price: Number.isFinite(stock.price) ? stock.price : null,
            stock_volume: Number.isFinite(stock.volume) ? stock.volume : null,
            market_price: Number.isFinite(market?.price) ? market.price : null,
            market_volume: Number.isFinite(market?.volume) ? market.volume : null,
            value: stock.valid && market?.valid && denominator > 0 && Number.isFinite(numerator / denominator)
                ? numerator / denominator * 100 : null
        };
    });
}

function recentCompletedFiveBars(rows, now) {
    const current = now.getTime();
    return [...rows.values()].filter(row => {
        const time = String(row.cntr_tm || '');
        if (!/^\d{14}$/.test(time)) return false;
        const start = Date.parse(`${time.slice(0,4)}-${time.slice(4,6)}-${time.slice(6,8)}T${time.slice(8,10)}:${time.slice(10,12)}:${time.slice(12,14)}+09:00`);
        return Number.isFinite(start) && start + 5 * 60000 <= current;
    }).sort((a,b) => String(b.cntr_tm).localeCompare(String(a.cntr_tm))).slice(0,5)
        .map(row => ({ cntr_tm: String(row.cntr_tm), cur_prc: row.cur_prc ?? null, trde_qty: row.trde_qty ?? null }));
}

function alignedFiveBarDebug(stockRows, marketRows, now) {
    const market = recentCompletedFiveBars(marketRows, now);
    return {
        fetched_at: now.toISOString(),
        stock: market.map(bar => {
            const row = stockRows.get(bar.cntr_tm);
            return { cntr_tm: bar.cntr_tm, cur_prc: row?.cur_prc ?? null, trde_qty: row?.trde_qty ?? null };
        }),
        market
    };
}

// minuteStore: kiwoom-minute-store(없으면 예전처럼 연속조회만). keepStock(code): 이 종목의 1분봉을 저장할지(종목수급 등록 종목만). 업종 지수는 늘 저장.
function createConcentrationChartService({ axios, getAccessToken, marketCache, now = () => new Date(), pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
    minuteStore = null, keepStock = () => false, directoryFile = null }) {
    const sessions = new Map();
    let stockDirectory = null;
    let directoryPromise = null;
    // ETF(marketCode 8, 2026-12-08 사용자 요청: 카드에서 고를 수 있게). 유가증권시장 상장이라 시장 비교는 코스피(001)로 한다.
    // 공용 marketCache에는 ETF를 코스피 종목으로 적지 않는다: 순위 표가 그 캐시의 '0' · '10'으로 ETF를 걸러낸다.
    const etfCodes = new Set();
    async function refreshStockDirectory() {
            if (!directoryPromise) directoryPromise = (async () => {
                const token = await getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY);
                const stocks = new Map();
                for (const market of ['0','10']) {
                    let nextKey = '';
                    for (let page = 0; page < 20; page++) {
                        const response = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { mrkt_tp: market }, {
                            headers: { Authorization: `Bearer ${token}`, 'api-id': 'ka10099', 'Content-Type': 'application/json',
                                'cont-yn': nextKey ? 'Y' : 'N', 'next-key': nextKey }, timeout: 10000 });
                        if ((response.data?.return_code != null && Number(response.data.return_code) !== 0) || !Array.isArray(response.data?.list))
                            throw new Error('종목 목록 조회에 실패했습니다.');
                        for (const row of response.data.list) {
                            const code = String(row.stk_cd || row.code || '').replace(/_(AL|NX)$/i,'');
                            const actualMarket = String(row.marketCode ?? market);
                            if (/^[0-9A-Za-z]{6}$/.test(code) && (row.stk_nm || row.name) && ['0','10','8'].includes(actualMarket))
                                stocks.set(code, { code, name: row.stk_nm || row.name, market: actualMarket === '10' ? 'Q' : 'K', ...(actualMarket === '8' ? { etf: true } : {}) });
                        }
                        await pause(220);
                        if (String(response.headers?.['cont-yn']).toUpperCase() !== 'Y') break;
                        const next = String(response.headers?.['next-key'] || '');
                        if (!next || next === nextKey || page === 19) throw new Error('종목 목록 연속조회에 실패했습니다.');
                        nextKey = next;
                    }
                }
                if (!stocks.size) throw new Error('종목 마스터가 비어 있습니다.');
                stockDirectory = [...stocks.values()];
                for (const row of stockDirectory) {
                    if (row.etf) etfCodes.add(row.code);
                    else marketCache[row.code] = { name: row.name, code: row.market === 'K' ? '0' : '10', type: row.market };
                }
                if (directoryFile) try { fs.mkdirSync(path.dirname(directoryFile), { recursive: true }); fs.writeFileSync(directoryFile, JSON.stringify(stockDirectory)); } catch (error) { console.warn('[StockMaster] 저장 실패:', error.message); }
            })().finally(() => { directoryPromise = null; });
            await directoryPromise;
        return stockDirectory.length;
    }
    // 새로 받지 못하면 지난번에 저장한 목록을 쓴다. 저장본도 없으면 원래 오류를 낸다.
    async function ensureDirectory() {
        if (stockDirectory) return;
        try { await refreshStockDirectory(); }
        catch (error) {
            let saved;
            try { saved = JSON.parse(fs.readFileSync(directoryFile, 'utf8')); } catch { throw error; }
            if (!Array.isArray(saved) || !saved.length) throw error;
            stockDirectory = saved;
            for (const row of saved) if (row.etf) etfCodes.add(row.code);
        }
    }
    const normalizeName = value => String(value).replace(/\s/g, '').toLocaleLowerCase();
    // 같은 조건이면 일반 종목을 ETF보다 앞에 둬 30건 제한에서 밀리지 않게 한다.
    function searchStocks(input) {
        const query = normalizeName(input || '');
        if (!query || query.length > 80) return [];
        if (!stockDirectory) throw Object.assign(new Error('종목 목록을 준비 중입니다. 잠시 후 다시 입력하세요.'), { status: 503 });
        return stockDirectory.filter(row => normalizeName(row.name).includes(query) || row.code.toLowerCase().includes(query))
            .sort((a,b) => Number(!normalizeName(a.name).startsWith(query)) - Number(!normalizeName(b.name).startsWith(query))
                || Number(!!a.etf) - Number(!!b.etf) || a.name.localeCompare(b.name, 'ko'))
            .slice(0, 30);
    }
    // 증권사를 부르지 않고 이미 받아 둔 종목 목록(메모리 또는 저장 파일)에서 시장 구분(K · Q)만 찾는다(2026-12-10).
    function marketsOf(codes) {
        let rows = stockDirectory;
        if (!rows) try { rows = JSON.parse(fs.readFileSync(directoryFile, 'utf8')); } catch { return {}; }
        if (!Array.isArray(rows)) return {};
        const wanted = new Set(codes), found = {};
        for (const row of rows) if (wanted.has(row.code) && /^[KQ]$/.test(row.market)) found[row.code] = row.market;
        return found;
    }
    // 종목 이름도 같은 방식으로 찾는다(2026-12-24, 메인창 테마 편집 창에서 저장된 코드의 이름을 보이려고).
    function namesOf(codes) {
        let rows = stockDirectory;
        if (!rows) try { rows = JSON.parse(fs.readFileSync(directoryFile, 'utf8')); } catch { return {}; }
        if (!Array.isArray(rows)) return {};
        const wanted = new Set(codes), found = {};
        for (const row of rows) if (wanted.has(row.code) && row.name) found[row.code] = row.name;
        return found;
    }
    async function searchStocksReady(input){
        const query=normalizeName(input || '');
        if(!query || query.length>80)return [];
        await ensureDirectory();
        return searchStocks(input);
    }
    async function resolveStock(input) {
        const text = String(input || '').trim();
        if (!text || text.length > 80) throw Object.assign(new Error('종목명 또는 종목코드를 입력하세요.'), { status: 400 });
        await ensureDirectory();
        const matches = stockDirectory.filter(row => row.code.toLowerCase() === text.toLowerCase() || normalizeName(row.name) === normalizeName(text));
        if (matches.length !== 1) throw Object.assign(new Error(matches.length ? '종목코드를 선택하세요.' : '종목을 찾을 수 없습니다.'), { status: 404 });
        return matches[0];
    }
    // 주문 호가 단위에 쓰는 ETF 판정(2026-12-08). 목록에 없으면(ETF가 없던 예전 저장본 포함) ka10100으로 확인하고, 확인하지 못하면 오류를 낸다.
    async function isEtf(code) {
        if (etfCodes.has(code)) return true;
        let listed = null;
        try { await ensureDirectory(); listed = stockDirectory.find(row => row.code === code); } catch {}
        if (listed) return !!listed.etf;
        const token = await getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim());
        const response = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: code }, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'api-id': 'ka10100' }, timeout: 5000 });
        const market = String(response.data?.marketCode ?? '');
        if (!market || (response.data?.return_code != null && Number(response.data.return_code) !== 0)) throw new Error('종목 구분을 확인하지 못했습니다.');
        if (market === '8') etfCodes.add(code);
        return market === '8';
    }
    function startStockDirectorySchedule() {
        const run = () => {
            const policy=require('./trading-session').current();if(policy && !policy.spotAt(now().getTime()))return;
            return refreshStockDirectory().then(count => console.log(`[StockMaster] ${count}종목 갱신`)).catch(error => console.warn('[StockMaster]', error.message));
        };
        run();
        function schedule() {
            const current = now().getTime();
            const korean = new Date(current + 9 * 3600000);
            let target = Date.UTC(korean.getUTCFullYear(), korean.getUTCMonth(), korean.getUTCDate(), 8, 42) - 9 * 3600000;
            if (target <= current) target += 24 * 3600000;
            const timer = setTimeout(() => { run(); schedule(); }, target - current);
            timer.unref?.();
        }
        schedule();
    }

    function cleanSessions() {
        for (const [id, session] of sessions) if (session.expires < Date.now() && !session.busy) sessions.delete(id);
        while (sessions.size > 64) {
            const oldest = [...sessions].find(([, session]) => !session.busy);
            if (!oldest) throw new Error('차트 조회가 많습니다. 잠시 후 다시 시도해 주세요.');
            sessions.delete(oldest[0]);
        }
    }
    const chartRequests=new Map();
    async function post(apiId,body,token,nextKey=''){
        const key=JSON.stringify([apiId,body,nextKey]);
        let task=chartRequests.get(key);
        if(!task){task=fetchPost(apiId,body,token,nextKey).finally(()=>chartRequests.delete(key));chartRequests.set(key,task);}
        const response=await task;
        return {data:structuredClone(response.data),headers:{...response.headers}};
    }
    async function fetchPost(apiId, body, token, nextKey = '') {
        const response = await axios.post('https://api.kiwoom.com/api/dostk/chart', body, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'api-id': apiId,
                'cont-yn': nextKey ? 'Y' : 'N', 'next-key': nextKey },
            timeout: 10000
        });
        if (response.data?.return_code != null && Number(response.data.return_code) !== 0) {
            throw new Error(response.data.return_msg || `${apiId} 조회 실패`);
        }
        return response;
    }
    async function marketFor(code, token) {
        if (etfCodes.has(code)) return 'K';
        const cached = marketCache[code] || marketCache[`${code}_AL`];
        const marketCode = String(cached?.code ?? '');
        if (['0', '10'].includes(marketCode)) return marketCode === '0' ? 'K' : 'Q';
        const response = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: code }, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'api-id': 'ka10100' }, timeout: 5000
        });
        const actualCode = String(response.data?.marketCode ?? response.data?.mkt_cd ?? '');
        if (!['0', '10', '8'].includes(actualCode) || (response.data?.return_code != null && Number(response.data.return_code) !== 0)) {
            throw Object.assign(new Error('시장구분을 확인할 수 없어 쏠림율을 계산할 수 없습니다.'), { status: 422 });
        }
        if (actualCode === '8') { etfCodes.add(code); return 'K'; }
        const type = actualCode === '0' ? 'K' : 'Q';
        marketCache[code] = { type, code: actualCode };
        return type;
    }
    function stream(apiId, body, field) {
        return { apiId, body, field, rows: new Map(), loaded: false, nextKey: '' };
    }
    async function loadPage(target, token) {
        const response = await post(target.apiId, target.body, token, target.nextKey);
        const rows = response.data?.[target.field];
        if (!Array.isArray(rows)) throw new Error(`${target.apiId} 차트 응답에 ${target.field}가 없습니다.`);
        for (const row of rows) {
            const key = String(row.cntr_tm || row.dt || '');
            if (key) target.rows.set(key, row);
        }
        const headers = response.headers || {};
        const next = String(headers['cont-yn'] || '').toUpperCase() === 'Y' ? String(headers['next-key'] || '') : '';
        if (next && next === target.nextKey) throw new Error('연속조회 키가 반복되어 추가 조회를 중단했습니다.');
        target.loaded = true;
        target.nextKey = next;
        if (target.rows.size > 50000) throw new Error('한 차트의 조회 한도에 도달했습니다. 봉 간격을 늘려 주세요.');
        await pause(220);
    }
    function earliest(target, mode, interval) {
        const keys = [...target.rows.values()].map(row => barKey(row, mode, interval)).filter(Boolean);
        return keys.length ? keys.reduce((a, b) => a < b ? a : b) : null;
    }
    // ---- 1분봉 날짜 단위 조회(2026-11-21, docs/CHART_DATA_STORAGE.md) ----
    const kstToday = () => now().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/-/g, '');
    // 한 종목(또는 업종)의 하루치 1분봉. 끝난 날은 저장 파일을 먼저 보고, 없으면 키움에서 그날을 받아 조건이 맞으면 저장한다.
    async function minuteDay({ apiId, field, body, symbol, keep }, day, token) {
        const today = kstToday();
        if (day < today) { const stored = minuteStore.read(symbol, day); if (stored) return { rows: stored.rows, prev: stored.prev, stored: true }; }
        const response = await post(apiId, { ...body, tic_scope: '1', ...(day === today ? {} : { base_dt: day }) }, token);
        const rows = response.data?.[field];
        if (!Array.isArray(rows)) throw new Error(`${apiId} 차트 응답에 ${field}가 없습니다.`);
        const more = String(response.headers?.['cont-yn'] || '').toUpperCase() === 'Y';
        const result = completeDay(rows, day, today, more);
        if (result.storable && keep) {
            try { minuteStore.save(symbol, day, result.rows, result.prev); }
            catch (error) { console.warn(`[KiwoomMinute] ${symbol} ${day} 저장 안 함: ${error.message}`); }
        }
        await pause(220);
        return { rows: result.rows, prev: result.prev, stored: false };
    }
    // 한 번에 최소 하루, 새 종목 행이 900개(키움 한 쪽 크기)가 될 때까지 날짜를 거슬러 간다. 키움에서 받는 날은 10일까지.
    // 응답에는 이번에 받은 날만 담는다(2026-11-22). 예전에는 세션에 쌓인 모든 날을 쪽마다 다시 보내 과거 구간에서 응답이
    // 0.5MB → 5MB로 커지고(LS 비교는 쪽마다 모든 날의 LS 거래대금을 다시 받음) 오라클 서버가 메모리 한도로 재시작했다.
    // 화면은 쪽을 시각 기준으로 합친다. 1분 쏠림율은 같은 분의 종목 · 지수 행만 쓰므로 날을 나눠 계산해도 값이 같다.
    async function dayQuery(session, cursor, token, input) {
        const stockRows = new Map(), indexRows = new Map();
        const indexCode = session.market === 'K' ? '001' : '101';
        const stockSource = { apiId: 'ka10080', field: 'stk_min_pole_chart_qry', body: { stk_cd: `${session.code}_AL`, upd_stkpc_tp: '0' },
            symbol: `${session.code}_AL`, keep: Boolean(keepStock(session.code)) };
        const indexSource = { apiId: 'ka20005', field: 'inds_min_pole_qry', body: { inds_cd: indexCode }, symbol: indexCode, keep: true };
        let next = session.nextDay, added = 0, days = 0, fetched = 0;
        while (next && (days === 0 || added < 900) && days < 30 && fetched < 10) {
            const stock = await minuteDay(stockSource, next, token);
            if (!stock.stored) fetched++;
            for (const row of stock.rows) stockRows.set(String(row.cntr_tm), row);
            if (!input.prices_only && stock.rows.length) {
                const index = await minuteDay(indexSource, next, token);
                for (const row of index.rows) indexRows.set(String(row.cntr_tm), row);
            }
            added += stock.rows.length; days++;
            next = stock.prev;
        }
        // 세션은 행을 쌓아 두지 않고 센 값만 둔다(지난날은 저장 파일에 있다).
        const loaded = session.dayLoaded ||= { stock: 0, index: 0, first: '' };
        loaded.stock += stockRows.size; loaded.index += indexRows.size;
        const firstKey = [...stockRows.keys()].sort()[0];
        if (firstKey && (!loaded.first || firstKey < loaded.first)) loaded.first = firstKey;
        session.stock = { ...session.stock, rows: new Map(), loaded: true };
        session.index = { ...session.index, rows: new Map(), loaded: true };
        session.nextDay = next;
        session.expires = Date.now() + TTL;
        return {
            success: true, market: session.market, mode: 'minute', interval: 1, cursor: next ? `day:${next}` : null,
            points: calculatePoints(stockRows, indexRows, 'minute', 1),
            debug_five_bars: null,
            has_more: Boolean(next), history_pending: false,
            history_progress: `${loaded.stock}:${loaded.index}:${loaded.first}`,
            calculation: 'stock: abs(int(cur_prc)) * int(trde_qty); market: (abs(int(cur_prc)) / 100) * (int(trde_qty) * 10000)',
            index_interval: 1
        };
    }
    // 야간 수집(supply-collect.js): 등록 종목의 끝난 하루(YYYYMMDD) 1분봉과 업종 지수를 화면을 열지 않아도 저장한다.
    async function collectMinuteDay(code, day) {
        if (!minuteStore) return 'off';
        const token = await getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim());
        const symbol = `${code}_AL`, indexCode = await marketFor(code, token) === 'K' ? '001' : '101';
        if (minuteStore.has(symbol, day) && minuteStore.has(indexCode, day)) return 'exists';
        const stock = await minuteDay({ apiId: 'ka10080', field: 'stk_min_pole_chart_qry', body: { stk_cd: symbol, upd_stkpc_tp: '0' }, symbol, keep: true }, day, token);
        if (!stock.rows.length) return 'empty';
        await minuteDay({ apiId: 'ka20005', field: 'inds_min_pole_qry', body: { inds_cd: indexCode }, symbol: indexCode, keep: true }, day, token);
        return minuteStore.has(symbol, day) && minuteStore.has(indexCode, day) ? 'saved' : 'failed';
    }
    // 거래대금 돌파용(2026-12-29, amount-max-collect.js): 한 종목의 끝난 하루 1분봉 행. 저장 파일이 있으면 그대로 읽고(증권사 호출 없음), 없으면 키움에서 받되 새로 저장하지는 않는다
    // (등록 종목이 아닌 표 종목의 1분봉 파일이 정리 대상 없이 쌓이지 않게).
    // 저장된 지난날 1분봉만 읽는다(증권사 호출 없음). 없으면 null.
    function storedMinuteRows(code, day) {
        if (!/^[0-9A-Za-z]{6}$/.test(code) || !/^\d{8}$/.test(day) || day >= kstToday()) return null;
        return minuteStore.read(`${code}_AL`, day)?.rows || null;
    }
    async function fetchMinuteRows(code, day) {
        if (!/^[0-9A-Za-z]{6}$/.test(code) || !/^\d{8}$/.test(day)) throw new Error('종목코드 또는 날짜가 올바르지 않습니다.');
        const token = await getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim());
        const symbol = `${code}_AL`;
        return (await minuteDay({ apiId: 'ka10080', field: 'stk_min_pole_chart_qry', body: { stk_cd: symbol, upd_stkpc_tp: '0' }, symbol, keep: false }, day, token)).rows;
    }
    async function query(input, owner) {
        cleanSessions();
        const code = String(input.code || '').replace(/_(AL|NX)$/i, '');
        const mode = input.mode || 'minute';
        const interval = Number(input.interval ?? 1);
        if (!/^[0-9A-Za-z]{6}$/.test(code) || !['minute', 'day'].includes(mode) || !MINUTE_SCOPES.includes(interval)) {
            throw Object.assign(new Error('종목코드 또는 봉 간격이 올바르지 않습니다.'), { status: 400 });
        }
        const appKey = (process.env.KIWOOM_APPKEY || '').trim();
        const secretKey = (process.env.KIWOOM_SECRETKEY || '').trim();
        if (!appKey || !secretKey) throw new Error('키움 API 키가 설정되지 않았습니다.');
        const token = await getAccessToken(appKey, secretKey);
        if (input.debug_five === true) {
            if (mode !== 'minute' || interval !== 5) throw Object.assign(new Error('디버깅은 5분봉만 지원합니다.'), { status: 400 });
            const market = await marketFor(code, token);
            // Only the latest raw pages are needed; avoid chart history coverage and sessions.
            const stock = await post('ka10080', { stk_cd: `${code}_AL`, tic_scope: '5', upd_stkpc_tp: '0' }, token);
            await pause(220);
            const index = await post('ka20005', { inds_cd: market === 'K' ? '001' : '101', tic_scope: '5' }, token);
            const stocks = stock.data?.stk_min_pole_chart_qry;
            const markets = index.data?.inds_min_pole_qry;
            if (!Array.isArray(stocks) || !Array.isArray(markets)) throw new Error('5분봉 원본 응답 필드를 확인할 수 없습니다.');
            const fetched = now();
            return { success: true, market, debug_five_bars: alignedFiveBarDebug(
                new Map(stocks.map(row => [String(row.cntr_tm), row])),
                new Map(markets.map(row => [String(row.cntr_tm), row])), fetched) };
        }
        let session;
        let cursor = input.cursor;
        // 1분봉 날짜 단위 조회의 커서는 "day:<다음 날>"이다(2026-11-22). 예전에는 서버 세션 번호(UUID)를 주고 세션이 쪽마다
        // 다음 날로 넘어가, 브라우저가 저장해 둔 첫 쪽(예전 세션 번호)으로 다시 더 불러오면 이미 넘어간 세션이 11/17~18을
        // 건너뛰고 11/13 · 11/16을 주었다(오라클 측정: 쏠림율 11/18 빈칸). 날짜 커서는 같은 요청에 늘 같은 쪽을 준다.
        const dayCursor = /^day:(\d{8})$/.exec(String(cursor || ''));
        if (dayCursor && minuteStore && mode === 'minute' && interval === 1) {
            session = { owner, code, mode, interval, market: await marketFor(code, token), pricesOnly: !!input.prices_only, dayBased: true, nextDay: dayCursor[1] };
        } else if (cursor) {
            session = sessions.get(cursor);
            if (!session || session.owner !== owner || session.code !== code || session.mode !== mode || session.interval !== interval || !!session.pricesOnly !== !!input.prices_only) {
                throw Object.assign(new Error('과거 조회가 만료되었습니다. 일/분 버튼을 눌러 다시 조회해 주세요.'), { status: 410 });
            }
            if (session.busy) throw Object.assign(new Error('이 차트의 이전 조회가 진행 중입니다.'), { status: 409 });
        } else {
            const market = await marketFor(code, token);
            const baseDate = now().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/-/g, '');
            // 과거 분봉 구간 보기(2026-11-21): base_dt(YYYYMMDD)를 주면 오늘이 아니라 그날 끝(19:59)부터 거슬러 받는다.
            // 키움 ka10080 · ka20005의 선택 항목 기준일자(base_dt). 2026-11-21 조회로 그날 19:59부터 900봉, 연속조회도 되는 것을 확인했다.
            const minuteBase = !(mode === 'day') && /^\d{8}$/.test(String(input.base_dt || '')) && String(input.base_dt) <= baseDate ? String(input.base_dt) : '';
            const indexInterval = INDEX_SCOPES.filter(value => interval % value === 0).at(-1);
            const daily = mode === 'day';
            session = {
                owner, code, mode, interval, market, pricesOnly:!!input.prices_only, expires: Date.now() + TTL,
                stock: stream(daily ? 'ka10081' : 'ka10080', {
                    // 일봉은 수정주가(2026-11-21). 일봉 쏠림율은 실제 거래대금(trde_prica)이라 수정 여부와 무관하다.
                    // 분봉은 가격 × 거래량으로 거래대금을 계산하므로 실제 체결값(0)을 둔다(키움 분봉은 1이어도 수정하지 않음을 확인).
                    stk_cd: `${code}_AL`, upd_stkpc_tp: daily ? '1' : '0',
                    ...(daily ? { base_dt: baseDate } : { tic_scope: String(interval), ...(minuteBase ? { base_dt: minuteBase } : {}) })
                }, daily ? 'stk_dt_pole_chart_qry' : 'stk_min_pole_chart_qry'),
                index: stream(daily ? 'ka20006' : 'ka20005', {
                    inds_cd: market === 'K' ? '001' : '101',
                    ...(daily ? { base_dt: baseDate } : { tic_scope: String(indexInterval), ...(minuteBase ? { base_dt: minuteBase } : {}) })
                }, daily ? 'inds_dt_pole_qry' : 'inds_min_pole_qry')
            };
            // 1분봉은 날짜 단위로 넘긴다(2026-11-21): 끝난 날은 저장 파일에서, 없는 날만 키움에서 base_dt로 그날을 받는다.
            if (minuteStore && mode === 'minute' && interval === 1) Object.assign(session, { dayBased: true, nextDay: minuteBase || baseDate });
            else { cursor = crypto.randomUUID(); sessions.set(cursor, session); }
        }
        session.busy = true;
        if (session.dayBased) {
            try { return await dayQuery(session, cursor, token, input); }
            finally { session.busy = false; }
        }
        // Work on copies so a failed page can be retried without losing its continuation key.
        const stock = { ...session.stock, rows: new Map(session.stock.rows) };
        const index = { ...session.index, rows: new Map(session.index.rows) };
        try {
            // Fill market history first if the previous request reached its bounded page budget.
            const previousStart = earliest(stock, mode, interval);
            const indexStart = earliest(index, mode, 1);
            const pendingMarket = previousStart && index.nextKey && (!indexStart || indexStart > previousStart);
            if (!pendingMarket && (!stock.loaded || stock.nextKey)) await loadPage(stock, token);
            const oldest = earliest(stock, mode, interval);
            let pages = 0;
            while (!input.prices_only && (!index.loaded || (oldest && index.nextKey && (!earliest(index, mode, 1) || earliest(index, mode, 1) > oldest))) && pages < 12) {
                await loadPage(index, token);
                pages++;
            }
            session.stock = stock;
            session.index = index;
            session.expires = Date.now() + TTL;
            const pending = !input.prices_only && Boolean(oldest && index.nextKey && (!earliest(index, mode, 1) || earliest(index, mode, 1) > oldest));
            return {
                success: true, market: session.market, mode, interval, cursor,
                points: calculatePoints(stock.rows, index.rows, mode, interval),
                debug_five_bars: mode === 'minute' && interval === 5 ? alignedFiveBarDebug(stock.rows, index.rows, now()) : null,
                has_more: Boolean(stock.nextKey || pending),
                history_pending: pending,
                history_progress: `${stock.rows.size}:${index.rows.size}:${earliest(stock,mode,interval)}:${earliest(index,mode,1)}`,
                calculation: mode === 'day' ? 'trde_prica * 1000000'
                    : 'stock: abs(int(cur_prc)) * int(trde_qty); market: (abs(int(cur_prc)) / 100) * (int(trde_qty) * 10000)',
                index_interval: mode === 'minute' ? Number(index.body.tic_scope) : null
            };
        } finally { session.busy = false; }
    }
    return { query, collectMinuteDay, fetchMinuteRows, storedMinuteRows, resolveStock, searchStocks, searchStocksReady, isEtf, marketsOf, namesOf, refreshStockDirectory, startStockDirectorySchedule };
}

module.exports = { createConcentrationChartService, calculatePoints, dailyTurnover, barKey, MINUTE_SCOPES, recentCompletedFiveBars, alignedFiveBarDebug };
