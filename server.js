require('dotenv').config();
// 한투 계좌 나누기(2026-12-07): 기존 계좌 EFRIEND_*_98, 종목수급 전용 계좌 EFRIEND_*_46. 키는 kis-accounts.js로만 읽는다.
const kisAccounts = require('./kis-accounts');
// 증권사 호출 스위치(2026-11-21): 로컬 PC는 기본으로 증권사 호출을 막는다(오라클과 같은 앱키라 오라클 한도를 깎지 않게). broker-calls.js 참고.
// axios · ws가 쓰는 http(s).request와 fetch를 감싸므로, 증권사 모듈을 불러오기 전에 둔다.
const brokerCalls = require('./broker-calls').createBrokerCalls({ log: message => fileLog(message) }).install();
const express = require('express');
const axios = require('axios');
// 키움 호출 관문(2026-11-21): 앱키마다 하나. 키움 REST(axios 기본 인스턴스)는 모두 자기 앱키 관문을 지난다. kiwoom-gate.js 참고.
// KIWOOM_GATE_MAIN=2,4(2026-11-30): 기본 앱키 관문의 1초 한도(API별, 앱키 전체)를 낮춘다. 오라클과 같은 기본 앱키를 쓰는 로컬 시험에서
// 오라클 호출(종목수급 · 시장수급 등)의 여유를 남기려는 것이다. 비우면 기본값(4, 12). 오라클에는 두지 않는다.
const kiwoomGateMain = String(process.env.KIWOOM_GATE_MAIN || '').match(/^\s*(\d+)\s*,\s*(\d+)\s*$/);
// 키움 한도 초과(429) 원인 진단(2026-12-30): 조회(ka…) 호출만 호출자 · 동시 건수를 기록한다. 주문(kt…)과 토큰 발급은 건드리지 않는다.
const kiwoomLimitDiag = require('./kiwoom-limit-diag').createKiwoomLimitDiag({ log: message => fileLog(message) });
const kiwoomGates = require('./kiwoom-gate').createKiwoomGates({ log: message => fileLog(message), diag: kiwoomLimitDiag,
    keyOptions: kiwoomGateMain ? { main: { perApi: Math.max(1, Number(kiwoomGateMain[1])), total: Math.max(1, Number(kiwoomGateMain[2])) } } : {} }).install(axios);
// 키움이 기본 앱키 토큰을 거부하면(8005) 그 토큰을 버리고 다음 호출에서 한 번 새로 받는다(2026-11-22).
kiwoomGates.onTokenRejected((key, token) => { if (key === 'main') rejectMainKiwoomToken(token); });
kiwoomLimitDiag.install(axios);
// TR별 전송 건수(2026-12-29): 최근 10분 동안 보낸 건수를 TR별로 남겨 ka90008 같은 호출량을 잰다(호출 이전 판단용, 동작에는 영향 없음).
const kiwoomGateSentBefore = new Map();
setInterval(() => {
    for (const g of kiwoomGates.stats()) {
        const before = kiwoomGateSentBefore.get(g.key) || {}, now = {}, delta = [];
        for (const [id, v] of Object.entries(g.byApi)) { now[id] = v.sent; const d = v.sent - (before[id] || 0); if (d > 0) delta.push([id, d]); }
        kiwoomGateSentBefore.set(g.key, now);
        if (delta.length) fileLog(`[키움 관문 전송] ${g.key} 앱키 · 최근 10분 ${delta.reduce((s, [, d]) => s + d, 0)}건 · ` + delta.sort((a, b) => b[1] - a[1]).map(([id, d]) => `${id} ${d}`).join(', '));
    }
    for (const g of kiwoomGates.stats()) if (g.waited || g.limited) fileLog(`[키움 관문] ${g.key} 앱키 · 보냄 ${g.sent} · 기다림 ${g.waited}(평균 ${Math.round(g.waitMs / Math.max(1, g.waited))}ms) · 한도 초과 ${g.limited} · ` + Object.entries(g.byApi).filter(([, v]) => v.waited || v.limited).map(([id, v]) => `${id} 기다림 ${v.waited} 초과 ${v.limited}`).join(', '));
}, 10 * 60000).unref();
const kisHttp = require('./kis-http').createKisHttp({ http: axios });
// 종목수급 전용 계좌(_46)가 있으면 한투 REST 큐도 따로 둔다(앱키마다 호출 한도가 따로라 큐를 나눠야 서로 밀어내지 않는다). 없으면 기존 큐를 그대로 쓴다.
const kisSupplyAccount = kisAccounts.supplyAccount(process.env);
const kisSupplyHttp = kisSupplyAccount.separate ? require('./kis-http').createKisHttp({ http: axios }) : kisHttp;
const indexHttp = require('./shared-index-http').createSharedIndexHttp({ http: axios });
const path = require('path');
const cors = require('cors');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const puppeteer = require('puppeteer');
const { createDailyCapture, captureCentralBanks } = require('./central-banks');
const { createInterestStore, captureInterestCharts } = require('./base-interest');
const crypto = require('crypto');
const { createConcentrationChartService, dailyTurnover } = require('./concentration-chart');
const { createRankIndependentRelay } = require('./rank-independent');
const { createRetainedLogs } = require('./retained-logs');
const { migrateSettingsNames } = require('./settings-filenames');
const { createVolatilityService } = require('./risk-volatility');
const { createLendableService, createLendableViewCache } = require('./lendable-stocks');
const { fillLendablePrices } = require('./lendable-prices');
const getLendableView = createLendableViewCache({ log: message => fileLog(message) });
// 대주 건별 스캔(CTSC2702R, 후보마다 1건)은 LENDABLE_SCAN=on인 서버에서만 돈다. 기본 꺼짐(2026-12-07): 한투 조회 줄(분당 약 109건)을
// 종목수급 순환 수집에 쓰기 위해서다. 꺼져 있으면 일괄 100건만 5분마다 받는다.
const lendableScanOn = () => /^(on|true|1)$/i.test(String(process.env.LENDABLE_SCAN || '').trim());
const lendableService = createLendableService({ http: kisHttp, log: message => fileLog(message), scanEnabled: lendableScanOn });
const volatilityService = createVolatilityService();
const { createBreadthService } = require('./breadth-service');
const sentimentService = createVolatilityService({ kind: 'sentiment' });
const { diskSpace } = require('./server-storage');
const { createSupplyService } = require('./supply-service');

// 전역 시장구분 캐시 (종목코드: 'K'/'Q') - 429 에러 방지용
const marketCache = {};
// 시장구분 저장(2026-12-29): 서버를 다시 켜도 알려진 종목은 ka10100을 다시 묻지 않는다(data/market-cache/market-cache.json).
const { isStockCode } = require('./market-cache-store');
// ka10100 호출 진단(2026-12-29): 장중 내내 10분에 130~250건 나가는 이유를 찾으려고 호출한 곳 · 코드 · 캐시 상태를 10분마다 한 줄로 남긴다. 동작은 바꾸지 않는다.
require('./ka10100-diag').createKa10100Diag({ lookup: code => marketCache[code], log: message => fileLog(message) }).install(axios);
const rankEtf = require('./rank-etf');

function resolveKiwoomMarketType(basicInfo, fallback = 'Q') {
    const marketName = String(basicInfo?.marketName || basicInfo?.mkt_nm || '').toUpperCase();
    if (marketName.includes('KOSDAQ') || marketName.includes('KSQ') || marketName.includes('코스닥')) return 'Q';
    if (marketName.includes('거래소') || marketName.includes('KOSPI') || marketName.includes('KSP') || marketName.includes('코스피') || marketName.includes('유가증권')) return 'K';

    const marketCode = String(basicInfo?.marketCode || basicInfo?.mkt_cd || '');
    if (marketCode === '0') return 'K';
    if (marketCode === '10') return 'Q';
    return fallback;
}

// 순위 표 두 개가 같은 종목의 ka10095 시세(체결강도 · 거래대금 · 시가총액)를 나눠 쓴다(2026-12-23). kiwoom-quotes.js 참고.
const kiwoomQuotes = require('./kiwoom-quotes').createKiwoomQuotes({ http: axios });

// 순위표 프로그램 순매수 금액(백만원, 2026-12-22): 종목별 ka90008 + 30초 재사용. program-net-buy.js 참고.
// 프로그램 순매수 원천(2026-12-29): PROGRAM_SOURCE=ls이면 통합(_AL) 종목을 LS t1637(두 번째 앱키 LS_APPKEY_50)에서 받고, 그 밖에는 키움 ka90008이다(docs/BROKER_LOAD_OFFLOAD_DESIGN.md).
// LS 기본 앱키는 2026-12-29부터 LS_APPKEY_73 · LS_SECRETKEY_73 이름만 읽는다(두 번째 키는 _50). 예전 이름만 남은 .env를 놓치지 않게 알린다.
if ((process.env.LS_APPKEY || process.env.LS_SECRETKEY) && !(process.env.LS_APPKEY_73 && process.env.LS_SECRETKEY_73)) console.warn('[Warning] .env에 예전 이름 LS_APPKEY · LS_SECRETKEY만 있습니다. LS_APPKEY_73 · LS_SECRETKEY_73로 이름을 바꿔야 LS 기능이 동작합니다.');
const programLsKey = { appKey: (process.env.LS_APPKEY_50 || '').trim(), secretKey: (process.env.LS_SECRETKEY_50 || '').trim() };
const programLs = programLsKey.appKey && programLsKey.secretKey ? require('./program-ls').createProgramLsFetcher({ http: axios,
    token: require('./ls-key-token').createLsKeyToken({ ...programLsKey, file: path.join(__dirname, 'data', 'ls-token', 'token-50.json'), http: axios, log: message => fileLog(message) }) }) : null;
const programNetBuy = require('./program-net-buy').createProgramNetBuyReader({ http: axios, log: message => fileLog(message),
    source: () => ((process.env.PROGRAM_SOURCE || 'kiwoom').trim().toLowerCase() === 'ls' ? 'ls' : 'kiwoom'), ls: programLs,
    fallbackPerMinute: Math.max(0, Number(process.env.PROGRAM_KIWOOM_FALLBACK_PER_MIN ?? 10) || 0), isTrading: () => { try { return tradingSession.spotAt() === true; } catch { return true; } },
    // 응답의 시간별 줄을 멀티 차트의 프로그램 선으로 남긴다(2026-12-28). 거래일 장 중에 전고 돌파 표가 기록한 종목만 남긴다.
    onRows: (key, rows) => {
        const now = new Date(Date.now() + 9 * 3600000), minute = now.getUTCHours() * 60 + now.getUTCMinutes();
        if (tradingSession.openDate(now.toISOString().slice(0, 10)) !== true) return;
        watchlistMinutes.recordProgram(now.toISOString().slice(0, 10).replaceAll('-', ''), String(key).replace(/_(AL|NX)$/i, ''), rows, minute);
    } });
setInterval(() => {
    const s = programNetBuy.takeStats();
    if (s.ls || s.lsFail || s.kiwoom || s.fallback || s.queue) fileLog(`[프로그램 원천] 최근 10분 LS ${s.ls}(오늘 줄 없음 ${s.noToday}) · LS 실패 ${s.lsFail} · 키움 ${s.kiwoom}(예비 ${s.fallback}) · LS 대기 ${s.queue}`);
}, 10 * 60000).unref();

// 시가총액 확인용 표본(2026-12-23): 순위표가 쓰는 ka10095의 mac(억원)을 주식수 × 현재가와 맞춰 보도록 처음 6건만 서버 기록에 남긴다.
let marketCapSamples = 0;
function logMarketCapSample(row) {
    if (marketCapSamples >= 6 || !row || row.mac == null) return;
    marketCapSamples++;
    const shares = Number(String(row.stkcnt ?? '').replace(/[^0-9.]/g, '')), price = Math.abs(Number(String(row.cur_prc ?? '').replace(/[^0-9.\-]/g, '')));
    const computed = shares > 0 && price > 0 ? Math.round(shares * price / 100000000) : null;
    fileLog(`[시가총액 표본] ${String(row.stk_cd || '').replace(/_(AL|NX)$/i, '')} mac=${row.mac} · 주식수=${row.stkcnt} · 현재가=${row.cur_prc} · 주식수×현재가=${computed ?? '?'}억 · 체결강도=${row.cntr_str}`);
}

async function addConcentrationRates(items, accessToken, amountField) {
    // 시장 전체 거래대금은 KOSPI/KOSDAQ별 1회씩 조회해 순위 종목에 배분한다.
    // ka20001: 업종현재거래량요청, trde_prica를 분모로 사용한다.
    const marketTurnover = {};
    for (const market of [
        { type: 'K', mrkt_tp: '0', inds_cd: '001' },
        { type: 'Q', mrkt_tp: '1', inds_cd: '101' },
    ]) {
        if (!items.some(item => item.mkt_type === market.type)) continue;
        try {
            const marketResponse = await axios.post(
                "https://api.kiwoom.com/api/dostk/sect",
                { mrkt_tp: market.mrkt_tp, inds_cd: market.inds_cd },
                {
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${accessToken}`,
                        "api-id": "ka20001",
                    },
                    timeout: 5000
                }
            );
            const rawTurnover = marketResponse.data?.trde_prica;
            const turnover = Number(String(rawTurnover ?? '').replace(/,/g, ''));
            if (Number.isFinite(turnover) && turnover > 0) {
                marketTurnover[market.type] = turnover;
            } else {
                console.warn(`⚠️ ka20001 ${market.type} 시장 거래대금 응답에 유효한 trde_prica가 없습니다.`);
            }
        } catch (marketError) {
            console.warn(`⚠️ ka20001 ${market.type} 시장 거래대금 조회 실패:`, marketError.response?.data || marketError.message);
        }
    }

    const dataWithConcentration = items.map(item => {
        const marketAmount = marketTurnover[item.mkt_type];
        const stockAmount = Number(String(item[amountField] ?? '').replace(/,/g, ''));
        const concentrationRate = Number.isFinite(stockAmount) && marketAmount > 0
            ? Math.round(stockAmount / marketAmount * 100)
            : null;
        return {
            ...item,
            market_trde_prica: marketAmount ?? null,
            concentration_rate: concentrationRate,
        };
    });

    return { items: dataWithConcentration, marketTurnover };
}

// Keep Korean-date log files for today and yesterday; clean at startup and midnight.
const LOG_DIR = path.join(__dirname, 'logs');
const retainedLogs = createRetainedLogs({ directory: LOG_DIR, names: ['server_debug.log', 'puppeteer_debug.log'] });
function fileLog(message) {
    console.log(message);
    retainedLogs.append('server_debug.log', message);
}
// 시장구분 저장 읽기 · 주기 저장(2026-12-29). fileLog(retainedLogs)가 준비된 뒤에 해야 한다: 저장 파일이 있을 때 읽으면서 로그를 남기는데, 위쪽에서 하면 서버가 시작하다 죽는다(2026-12-29 오라클 재시작 반복).
{ const marketCacheStore = require('./market-cache-store').createMarketCacheStore({ file: require('path').join(__dirname, 'data', 'market-cache', 'market-cache.json'), cache: marketCache, log: message => fileLog(message) }); marketCacheStore.load(); marketCacheStore.start(); }
require('./supply-store').setReport(fileLog);

const app = express();
app.use(kiwoomLimitDiag.middleware);
const PORT = process.env.PORT || 3001;
const tradingSession = require('./trading-session').createTradingSession({
    directory:path.join(__dirname,'data','trading-session'),
    loadCalendar:async date=>{
        const domain=(process.env.EFRIEND_DOMAIN || '').trim(),appKey=kisAccounts.mainAccount(process.env).appKey,secretKey=kisAccounts.mainAccount(process.env).secretKey;
        if(!domain || !appKey || !secretKey)throw Error('Market calendar credentials unavailable');
        const response=await kisHttp.get(domain+'/uapi/domestic-stock/v1/quotations/chk-holiday',{
            params:{BASS_DT:date,CTX_AREA_FK:'',CTX_AREA_NK:''},
            headers:{authorization:'Bearer '+await getEfriendAccessToken(domain,appKey,secretKey),appkey:appKey,appsecret:secretKey,tr_id:'CTCA0903R',custtype:'P'},timeout:10000
        });
        if(String(response.data.rt_cd)!=='0')throw Error('Market calendar unavailable');
        return response.data.output;
    }
});
require('./trading-session').install(tradingSession);
// 수능일 개장 지연 표 알림: 10/20부터 그해 수능일이 market-open-delay.js에 없으면 하루 한 번 로그에 남긴다(화면 알림은 /api/trading-session의 examReminder).
{
    let remindedDay = '';
    const remind = () => {
        const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), message = require('./market-open-delay').examReminder(today);
        if (message && remindedDay !== today) { remindedDay = today; console.warn('[개장 지연] ' + message); fileLog('[개장 지연] ' + message); }
    };
    remind(); setInterval(remind, 3600000).unref?.();
}
app.get('/api/trading-session',(req,res)=>{const snapshot=tradingSession.snapshot(),delay=require('./market-open-delay');res.set('Cache-Control','no-store').json({...snapshot,examReminder:delay.examReminder(snapshot.date),openDelays:delay.openDelayMap(Object.keys(snapshot.days || {}))});});
app.get('/api/trading-session/calendar',async(req,res)=>{
    try{res.set('Cache-Control','no-store').json(await tradingSession.calendarRange(req.query.from,req.query.to));}
    catch(error){res.status(error.status || 502).json({error:'Market calendar unavailable'});}
});
const SERVER_START_TIME = new Date().toLocaleString();
const GOOGLE_OAUTH_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '218429663028-l66pfc3i804uec317arj717r1hrf519u.apps.googleusercontent.com';
const AUTH_ADMIN_EMAIL = 'azikanbal@gmail.com';
const AUTHORIZED_EMAILS_FILE = path.join(__dirname, 'authorized_emails.json');
const { createSessionStore } = require('./auth-session-store');
const authSessionStore = createSessionStore({
    filename: path.join(__dirname, 'data', 'auth-private', 'sessions.json'),
    allowed: email => email === AUTH_ADMIN_EMAIL || readAuthorizedEmails().includes(email)
});

// 미들웨어 설정
const quickNoteGrants = new Map();
const viWindowAccess = require('./vi-monitor-routes').createViWindowAccess({ session: req => getSessionFromRequest(req) });
// 대주 StopLoss 독립창(2026-11-20): 데스크톱 앱 안의 대주창은 메인 화면이 받은 토큰(X-SS-Token)으로 대주 API를 쓴다.
const shortStopLossWindow = require('./short-stoploss-window').createShortStopLossWindowAccess({ session: req => getSessionFromRequest(req), allowed: req => req.authUser?.email === AUTH_ADMIN_EMAIL });
// 멀티 트래킹 독립창(2026-12-08, docs/MULTI_TRACKING_POLICY.md): 저장 파일만 읽는다. 서비스들은 아래에서 만들어지므로 늦게 가져다 쓴다.
// 전고 돌파 표를 조회할 때 받는 ka10095 · ka90008 응답의 분 기록(2026-12-28, 최근 7일). 멀티 차트가 등록되지 않은 종목의 분봉 · 거래대금 · 체결강도 · 프로그램을 그린다.
const { tradeState } = require('./quote-trade');
const watchlistMinutes = require('./watchlist-minutes').createWatchlistMinutes({ supplement: (code, day) => strengthService.stored(code, `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`).map(point => ({ minute: Number(String(point.time).slice(8, 10)) * 60 + Number(String(point.time).slice(10, 12)), price: Number(point.price), volume: Number(point.volume) })), directory: path.join(__dirname, 'data', 'watchlist-minutes'), log: message => fileLog(message), openDate: date => tradingSession.openDate(date) });
const multiTracking = require('./multi-tracking').createMultiTracking({
    supply: { get store() { return supplyService.store; }, configure: (...args) => supplyService.configure(...args) },
    supplyMinute: query => kisStockSupplyService.query(query), supplyDays: code => kisStockSupplyService.store.dates(code),
    strength: { listDays: code => strengthService.listDays(code), stored: (code, day) => strengthService.stored(code, day) },
    minuteStore: { read: (symbol, day) => kiwoomMinuteStore.read(symbol, day), days: symbol => kiwoomMinuteStore.days(symbol) },
    openDate: date => tradingSession.openDate(date), openDelays: days => require('./market-open-delay').openDelayMap(days),
    session: req => getSessionFromRequest(req), log: message => fileLog(message),
    settingsFile: () => SETTINGS_FILE, daily: { saved: symbol => kiwoomDailyStore.saved(symbol) },
    marketsOf: codes => concentrationChartService.marketsOf(codes),
    // 멀티 차트 창(2026-12-27): 전고 돌파 표의 날짜 · 종목과 같은 상태를 읽고 바꾼다(아래 breakoutChart).
    breakout: { view: () => breakoutChart.view(), setDate: date => breakoutChart.setDate(date), setCandle: value => breakoutChart.setCandle(value), list: () => breakoutChart.list(), hide: code => breakoutChart.hide(code), addManual: (code, name) => breakoutChart.addManual(code, name), removeManual: code => breakoutChart.removeManual(code), setTheme: (code, theme) => breakoutChart.setTheme(code, theme) },
    searchStocks: query => concentrationChartService.searchStocksReady(query), minutes: watchlistMinutes,
    // 종목 카드의 테마 선택에 보여 줄 등록된 모든 테마(종목 테마 저장소의 모든 단어, 많이 쓰는 순 → 가나다)
    themeWords: () => { const count = new Map(); for (const text of Object.values(stockThemes.all())) for (const word of new Set(String(text || '').split(/[,，]/).map(item => item.trim()).filter(Boolean))) count.set(word, (count.get(word) || 0) + 1); return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko')).map(([word]) => word); }
});
app.use(cors());
// 2026-12-30: 느린 요청(1초 넘음, 전고 돌파 갱신은 300ms 넘음)과 이벤트 루프 지연(300ms 넘음)을 서버 로그에 남긴다. 브라우저 대기와 서버 지연을 가르는 용도.
app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => { const ms = Date.now() - started; const limit = req.path === '/api/breakout-view' || req.path === '/api/multi-tracking/chart-view' ? 300 : 1000; if (ms > limit) fileLog(`[느린 요청] ${req.method} ${req.path} ${ms}ms (${res.statusCode})`); });
    next();
});
{ let lagAt = Date.now(), lagLogged = 0; setInterval(() => { const now = Date.now(), lag = now - lagAt - 250; lagAt = now; if (lag > 300 && now - lagLogged > 5000) { lagLogged = now; fileLog(`[이벤트 루프 지연] ${lag}ms`); } }, 250).unref(); }
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use((req, res, next) => {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (req.protocol === 'http' && ['localhost', '127.0.0.1'].includes(host)) {
        res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
    }
    next();
});

// Independent-window traffic is intentionally excluded from console/file logs.
app.use((req, res, next) => {
    if (req.path === '/api/rank-independent' || req.path.startsWith('/api/rank-independent/')) return next();
    console.log("=========================================");
    console.log(`[${new Date().toLocaleTimeString()}] 요청 발생: ${req.method} ${req.url}`);
    next();
});

// 이 서버 안에서 온 요청인가(127.0.0.1이고 프록시 머리말이 없음).
function isServerLocalRequest(req) {
    return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'];
}
// Protect every API route, including handlers registered earlier in this file.
// Only the Google sign-in handshake and session lifecycle endpoints are public.
app.use('/api', (req, res, next) => {
    if (req.method === 'OPTIONS' || ['/auth/login', '/auth/session', '/auth/logout'].includes(req.path)) return next();
    if (viWindowAccess.handles(req)) return viWindowAccess.authorize(req, res, next);
    if (shortStopLossWindow.handles(req)) return shortStopLossWindow.authorize(req, res, next);
    if (multiTracking.handles(req)) return multiTracking.authorize(req, res, next);
    // This single endpoint uses a short-lived, scoped capability instead of browser cookies.
    if (req.method === 'POST' && /^\/rank-independent\/peer\/[a-f0-9]{32}(\/exchange)?$/.test(req.path)) return next();
    if ((req.path === '/quick-note' || req.path === '/market-alerts' || req.path === '/market-alerts/acknowledge') && ['GET', 'POST'].includes(req.method) && req.headers['x-note-token']) {
        const token = req.headers['x-note-token'];
        const grant = quickNoteGrants.get(token);
        if (!grant || grant.expiresAt < Date.now() || !getSessionFromRequest({ headers: { cookie: grant.cookie } })) {
            quickNoteGrants.delete(token);
            return res.status(401).json({ success: false, error: '메인 화면에서 노트 아이콘을 다시 눌러 연결하세요.' });
        }
        grant.connected = true;
        req.authUser = getSessionFromRequest({ headers: { cookie: grant.cookie } }); // 시장경보 읽기 · 확인(2026-12-12)에 쓴다
        return next();
    }
    // 이 서버 안(127.0.0.1, 프록시 머리말 없음)에서 거래대금 최고값을 한 번에 채우는 호출만 로그인 없이 받는다(2026-12-29).
    if (req.method === 'POST' && req.path === '/watchlist_amount_max_backfill' && isServerLocalRequest(req)) return next();
    const session = getSessionFromRequest(req);
    if (!session) return res.status(401).json({ success: false, error: '로그인이 필요합니다.' });
    req.authUser = session;
    next();
});

// Chart data revisions: the browser cache drops a route's saved responses when its past data changed.
const chartRevisions = require('./chart-revisions').createChartRevisions({
    dataDirectory: path.join(__dirname, 'data'), directory: path.join(__dirname, 'data', 'chart-revisions'), log: message => fileLog(message)
});
app.get('/api/chart-revisions', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ success: true, revisions: chartRevisions.check() }); }
    catch (error) { res.status(500).json({ success: false, error: error.message }); }
});
app.use('/api', (req, res, next) => {
    try { const revision = chartRevisions.revisionOf(req.baseUrl + req.path); if (revision) res.set('X-Chart-Revision', revision); } catch {}
    next();
});

app.use('/api',(req,res,next)=>{
    const value=backgroundRefreshService.cached(req.method,req.baseUrl+req.path,req.query);
    if(value){
        // 서버가 미리 받아 둔 응답에도 지금의 테마를 다시 붙인다(방금 바꾼 테마가 옛 응답에 가려지지 않게, 2026-12-22).
        const bare=item=>String(item?.stk_cd||'').replace(/_(AL|NX)$/i,'');
        try{
            const path=req.baseUrl+req.path;
            if(path==='/api/transaction_rank')stockThemes.attach(value.items,bare);
            else if(path==='/api/stock'&&value.data){stockThemes.attach(value.data.kiwoom,bare);stockThemes.attach(value.data.efriend,item=>String(item?.pdno||'').trim());}
        }catch{}
        return res.set('Cache-Control','no-store').json(value);
    }
    next();
});
app.get('/api/server/storage', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await diskSpace(path.join(__dirname, 'data'))); }
    catch { res.status(503).json({ success: false, error: '서버 디스크 용량을 확인할 수 없습니다.' }); }
});

createRankIndependentRelay({
    canAutoRefresh:()=>tradingSession.spotAt(),session:()=>tradingSession.snapshot(),
    onPeerActivity:(id,active)=>backgroundRefreshService.touchBrowser('independent:'+id,active,120000),
    marketAlerts: { snapshot: user => marketAlertService.snapshot(user), acknowledge: (user, ids) => marketAlertService.acknowledge(user, ids) },
    refresh: async (snapshot, email) => {
        const data = await new Promise((resolve, reject) => {
            transactionRankHandler({ query: { mrkt_tp: snapshot.conditions?.mrktTp, stex_tp: snapshot.conditions?.stexTp, etf: snapshot.conditions?.rankIncludeEtf } },
                { status() { return this; }, json: resolve }).catch(reject);
        });
        if (!data.success) throw new Error(data.error || '거래대금 조회 실패');
        let chart = snapshot.chart;
        if (chart?.selection?.code) {
            const result = await concentrationChartService.query({ code: chart.selection.code, mode: chart.mode, interval: chart.interval }, email);
            if (!result.success) throw new Error(result.error || '차트 조회 실패');
            chart = { ...chart, points: result.points, cursor: result.cursor, hasMore: result.has_more, busy: false, status: '조회 완료', revision: Date.now() };
        }
        let peerChart = null;
        if (snapshot.peerChart?.selection?.code) {
            const selection = snapshot.peerChart;
            const query = selection.mode === 'minute' ? lsComparisonService.concentration : concentrationChartService.query;
            const result = await query({ code: selection.selection.code, mode: selection.mode, interval: selection.interval }, email);
            if (!result.success) throw new Error(result.error || '독립창 차트 조회 실패');
            peerChart = { ...selection, points: result.points, cursor: result.cursor, hasMore: result.has_more, busy: false, status: '조회 완료' };
        }
        const refreshSupply = async (state, peer = false) => {
            if (!state) return null;
            const config = supplyService.summary();
            const selected = config.archive.some(stock => stock.code === state.selected) ? state.selected : config.stocks[0]?.code || '';
            if (!selected) return { ...state, config, selected, points: [], candles: [] };
            // 분봉 수급은 한투 자료 한 곳에서만 읽는다(2026-11-22).
            const result = await (state.mode === 'minute' ? kisStockSupplyService : supplyService).query({ code: selected, mode: state.mode });
            const prices = state.mode === 'day' ? { points: result.candles || [] } : await supplyService.candles({ code: selected, mode: state.mode });
            return { ...state, config, selected, points: result.points, candles: prices.points, cursor: result.cursor, hasMore: result.has_more,
                priceCursor: prices.cursor, minuteDays: prices.date ? [prices.date] : [], priceHistory: prices.date ? [[prices.date, prices.cursor || null]] : [], chartMessage: result.warnings?.join(' · ') || '', connection: { ok: !result.warnings?.some(text => /실패|오류/.test(text)), at: Date.now() } };
        };
        const supply = await refreshSupply(snapshot.supply), peerSupply = await refreshSupply(snapshot.peerSupply, true);
        return { items: data.items, chart, peerChart, supply, peerSupply };
    },
    request: async (command, email) => {
        const url = new URL(command.path, 'http://localhost');
        if (url.pathname === '/api/ls-concentration-chart') return lsComparisonService.concentration(command.body || {}, email);
        if (url.pathname === '/api/kis-supply/chart') return kisStockSupplyService.query(Object.fromEntries(url.searchParams));
        if (url.pathname === '/api/concentration-chart') return concentrationChartService.query(command.body || {}, email);
        if (url.pathname === '/api/concentration-stock') return { success: true, stock: await concentrationChartService.resolveStock(url.searchParams.get('q')) };
        if (url.pathname === '/api/concentration-stocks') return { success: true, stocks: await concentrationChartService.searchStocksReady(url.searchParams.get('q')) };
        if (url.pathname === '/api/supply/watchlist') return command.method === 'PUT'
            ? supplyService.configure(command.body?.codes, command.body?.revision, command.body?.keep, command.body?.themes) : supplyService.summary();
        if (url.pathname === '/api/supply/chart') return supplyService.query(Object.fromEntries(url.searchParams));
        if (url.pathname === '/api/supply/candles') return supplyService.candles(Object.fromEntries(url.searchParams));
        if (url.pathname === '/api/strength/chart') return strengthService.query(Object.fromEntries(url.searchParams));
        if (url.pathname === '/api/day-ma') return dayMaService.query(Object.fromEntries(url.searchParams));
        if (url.pathname === '/api/chart-revisions') return { success: true, revisions: chartRevisions.check() };
        throw new Error('지원하지 않는 요청입니다.');
    }
}).mount(app);
// 지난날 키움 1분봉 저장 파일(2026-11-21, docs/CHART_DATA_STORAGE.md). 쏠림율 · 한투/LS 비교 기준 · 종목수급 캔들이 한 벌을 함께 쓴다.
// 종목은 종목수급 등록 · 보관 종목만 저장하고, 업종 지수(001/101)는 늘 저장한다.
const kiwoomMinuteStore = require('./kiwoom-minute-store').createKiwoomMinuteStore({ directory: path.join(__dirname, 'data', 'kiwoom-minute') });
const minuteStoreOptions = { minuteStore: kiwoomMinuteStore, keepStock: code => { try { return supplyService.store.config().archive.some(stock => stock.code === code); } catch { return false; } } };
// 지난날 키움 일봉(ka10081 종목 · ka20006 지수) 저장(2026-11-22, kiwoom-daily-store.js): 다 받은 구간은 파일에서 답한다.
const kiwoomDailyStore = require('./kiwoom-daily-store').createKiwoomDailyStore({ directory: path.join(__dirname, 'data', 'kiwoom-daily'), log: fileLog });
const kiwoomDailyHttp = kiwoomDailyStore.wrap(indexHttp);
// 관심종목 카드(2026-12-23): 정배열 + N일 신고가 종목만. 일봉은 위 저장소에서 종목당 하루 한 번만 받는다(watchlist-screen.js).
// 전고돌파 처음 본 시각(2026-12-23): 날짜|기간|종목 → 시각(ms). 서버 메모리에만 두며 조회 주기 단위로 알 수 있다.
const watchlistBreakoutSeen = new Map();
const watchlistScreen = require('./watchlist-screen').createWatchlistScreen({ http: kiwoomDailyHttp, log: message => fileLog(message) });
// 전고 돌파 표 날짜별 저장(2026-12-27): 최근 7일치만 둔다. 과거 날짜를 고르면 이 저장본을 쓰고, 없으면 저장된 일봉으로 다시 계산한다.
// 오늘 한 번이라도 잡힌 종목(2026-12-30): 서버를 껐다 켜도 그날 잡힌 종목을 표에 계속 보여 주려고 파일에 남긴다(watchlist-caught.js, 그날 하루치).
const watchlistCaught = require('./watchlist-caught').createWatchlistCaught({ directory: path.join(__dirname, 'data', 'watchlist-caught'), log: message => fileLog(message) });
const watchlistSnapshots = require('./watchlist-snapshots').createWatchlistSnapshots({ directory: path.join(__dirname, 'data', 'watchlist-snapshots'), log: message => fileLog(message) });
const watchlistPastCache = new Map(); // 과거 날짜 계산 결과(날짜가 지난 표는 안 바뀌므로 서버가 켜져 있는 동안 재사용)
const concentrationChartService = createConcentrationChartService({ axios: kiwoomDailyHttp, getAccessToken, marketCache, ...minuteStoreOptions,
    directoryFile: path.join(__dirname, 'data', 'stock-directory.json') });
// 종목 테마(2026-12-22): 사용자 설정 파일(SETTINGS_FILE)의 stockThemes 한 곳. 순위 표와 수급 종목 추가 창이 함께 쓴다.
const stockThemes = require('./stock-themes').createStockThemes({ file: () => SETTINGS_FILE });
const supplyService = createSupplyService({
    themes: stockThemes,
    directory: path.join(__dirname, 'data', 'supply'), http: kiwoomDailyHttp, minuteStore: kiwoomMinuteStore,
    historyDirectory: path.join(__dirname, 'data', 'daily-history', 'kiwoom-stock-flow'), // 끝난 날 일별 수급(2026-11-22)
    getToken: () => getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY),
    resolveStock: code => concentrationChartService.resolveStock(code),
    onAdded: codes => programBackfill.add(codes) // 아래 종목수급(한투) 저장소를 만든 뒤의 값(등록 요청 때만 불린다)
});
const breadthService = createBreadthService({
    directory: path.join(__dirname, 'data', 'breadth', 'markets'),
    legacyKospiDirectory: path.join(__dirname, 'data', 'breadth', 'kospi'),
    legacyCombinedDirectory: path.join(__dirname, 'data', 'breadth'),
    legacyFile: fs.existsSync(path.join(__dirname, 'data', 'breadth', 'kospi', 'daily.json'))
        ? path.join(__dirname, 'data', 'breadth', 'kospi', 'daily.json')
        : path.join(__dirname, 'data', 'volatility', 'new-highs-lows.json'),
    http: axios, getToken: () => getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY), supply: supplyService,
    // ADR official advancing/declining counts (LS t1514) share the server's LS token.
    getLsToken: () => lsMarketSupplyProvider.accessToken(),
    // Day axis from the shared index candles (indexCandleStore is defined below; used only at query time).
    indexCandles: { referencePage: options => indexCandleStore.referencePage(options) }
});
// One shared Kiwoom index series per market/mode: candle API, chart reference pages and
// turnover all read it, so every card shows the same index candles.
const indexCandleStore = require('./index-candle-store').createIndexCandleStore({
    minuteStore: kiwoomMinuteStore, // 지난 구간 1분봉은 저장 파일(2026-11-22)
    http: kiwoomDailyHttp, // 지난날 일봉도 저장 파일

    getToken: () => {
        const appKey = (process.env.KIWOOM_APPKEY || '').trim(), secretKey = (process.env.KIWOOM_SECRETKEY || '').trim();
        if (!appKey || !secretKey) throw new Error('API 키 설정 필요');
        return getAccessToken(appKey, secretKey);
    }
});
const turnoverService = require('./turnover-service').createTurnoverService({
    http: indexHttp, getToken: () => getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY), indexCandles: indexCandleStore
});
app.get('/api/turnover/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await turnoverService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ error: error.message }); }
});
const chartReferenceService = require('./chart-reference-service').createChartReferenceService({ store: indexCandleStore });
const marketSupplyService = require('./market-supply-service').createMarketSupplyService({
    futuresDaytimeOnly: true, collectSpot: false, // 현물 분봉 수급은 키움 한 곳(2026-11-22)
    directory: path.join(__dirname, 'data', 'market-supply'), http: kisHttp,
    credentials: () => ({ domain: (process.env.EFRIEND_DOMAIN || '').trim(), appKey: kisAccounts.mainAccount(process.env).appKey, secretKey: kisAccounts.mainAccount(process.env).secretKey }),
    getToken: () => getEfriendAccessToken((process.env.EFRIEND_DOMAIN || '').trim(), kisAccounts.mainAccount(process.env).appKey, kisAccounts.mainAccount(process.env).secretKey),
    reference: chartReferenceService, supply: supplyService
});
const lsMarketSupplyProvider = require('./ls-market-supply').createLsMarketSupply({
    directory: path.join(__dirname, 'data', 'ls-market-supply'), http: axios, supply: supplyService,
    // Shared with local scheduled scripts (dev/server-ls-token.cjs) so they never issue their own LS token.
    tokenFile: path.join(__dirname, 'data', 'ls-token', 'token.json'),
    validationDefaults: require('./ls-market-validation'),
    // REST polling by default, which frees an LS websocket session. LS_MARKET_SUPPLY_MODE=websocket restores the socket.
    mode: () => (process.env.LS_MARKET_SUPPLY_MODE || 'rest').trim(),
    credentials: () => ({ appKey: (process.env.LS_APPKEY_73 || '').trim(), secretKey: (process.env.LS_SECRETKEY_73 || '').trim() })
});
// Every LS REST caller shares this axios and one LS token. A token rejection clears it so the next
// call issues a new one; before 2026-11-07 a rejected token was kept until it expired (11/6 outage).
{
    const { lsTokenRejected } = require('./ls-market-supply');
    const isLs = config => { const url = String(config?.url || ''); return url.startsWith('https://openapi.ls-sec.co.kr:8080/') && !url.includes('/oauth2/'); };
    // KIS answers an invalid or expired token with msg_cd EGW00121 / EGW00123 (often HTTP 500).
    const isKis = config => String(config?.url || '').includes('/uapi/');
    const kisTokenRejected = data => ['EGW00121', 'EGW00123'].includes(String(data?.msg_cd || ''));
    const check = response => {
        if (isLs(response?.config) && lsTokenRejected(response.status, response.data) && lsMarketSupplyProvider.invalidateToken()) console.warn('[LS] 토큰 거절 · 다음 조회에서 다시 발급');
        if (isKis(response?.config) && kisTokenRejected(response.data) && invalidateKisToken(response.config.headers?.appkey || response.config.headers?.get?.('appkey'))) console.warn('[KIS] 토큰 거절 · 다음 조회에서 다시 발급');
    };
    axios.interceptors.response.use(response => { check(response); return response; }, error => { check(error.response); throw error; });
}
// 장운영 알림은 오라클에서만, VI 모니터는 2026-11-10부터 로컬 PC에서만 받는다(vi-alerts-host.js).
const { viRealtime, alertsRealtime, stockFuturesCollect, viHistoryDays, viAlertsStartupLines } = require('./vi-alerts-host');
const marketAlertService = require('./market-alert-service').createMarketAlerts({
    directory: path.join(__dirname, 'data', 'market-alerts'), getToken: () => lsMarketSupplyProvider.accessToken(),
    rejectToken: () => lsMarketSupplyProvider.invalidateToken(),
    enabled: alertsRealtime, openDate: date => tradingSession.openDate(date) // openDate: 만기일 알림(휴장이면 직전 거래일)
});
// VI: Kiwoom realtime 1h events, NH current prices, LS daily masters. Run it on one server only (viRealtime above):
// the server with it off does not connect even when a VI window opens.
let viQuoteHandler = () => {};
const viQuoteFeed = require('./nh-quote-feed').createNhQuoteFeed({
    credentials: () => ({ appKey: (process.env.NAMU_APPKEY || '').trim(), secretKey: (process.env.NAMU_SECRETKEY || '').trim() }),
    tokenFile: path.join(__dirname, 'data', 'nh-plug', 'token.json'), onQuote: quote => viQuoteHandler(quote)
});
// 주식선물 1분봉(한투 FHKIF03020200, 시장 JF): 종목 선물 수급 카드와 VI 창(해제 때 선물 가격 확인)이 같이 쓴다.
async function kisFuturesMinute({ code, date, hour }) {
    const domain = (process.env.EFRIEND_DOMAIN || '').trim(), appKey = kisAccounts.mainAccount(process.env).appKey, secretKey = kisAccounts.mainAccount(process.env).secretKey;
    if (!domain || !appKey || !secretKey) throw Error('한투 키 없음');
    const response = await kisHttp.get(domain + '/uapi/domestic-futureoption/v1/quotations/inquire-time-fuopchartprice', {
        params: { FID_COND_MRKT_DIV_CODE: 'JF', FID_INPUT_ISCD: code, FID_HOUR_CLS_CODE: '60', FID_PW_DATA_INCU_YN: 'Y', FID_FAKE_TICK_INCU_YN: 'N', FID_INPUT_DATE_1: date, FID_INPUT_HOUR_1: hour },
        headers: { authorization: 'Bearer ' + await getEfriendAccessToken(domain, appKey, secretKey), appkey: appKey, appsecret: secretKey, tr_id: 'FHKIF03020200', custtype: 'P' }, timeout: 15000
    });
    if (String(response.data?.rt_cd) !== '0') throw Error(`FHKIF03020200 ${response.data?.msg_cd || ''} ${response.data?.msg1 || ''}`.trim());
    return response.data?.output2 || [];
}
const viMonitorService = require('./vi-monitor-service').createViMonitor({
    directory: path.join(__dirname, 'data', 'vi-monitor'), getToken: () => lsMarketSupplyProvider.accessToken(), http: axios,
    enabled: viRealtime, historyDays: viHistoryDays(),
    kiwoomToken: () => getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim()),
    rejectKiwoomToken: () => rejectMainKiwoomToken(),
    quoteFeed: viQuoteFeed, log: fileLog,
    // NXT 행 매수 10호가 평균: 한투 NX 호가 조회(kis-nxt-book.js), NXT 발동 행이 켜져 있는 동안만 5초마다.
    nxtBook: require('./kis-nxt-book').createKisNxtBook({
        credentials: () => ({ domain: (process.env.EFRIEND_DOMAIN || '').trim(), appKey: kisAccounts.mainAccount(process.env).appKey, secretKey: kisAccounts.mainAccount(process.env).secretKey }),
        getToken: () => getEfriendAccessToken((process.env.EFRIEND_DOMAIN || '').trim(), kisAccounts.mainAccount(process.env).appKey, kisAccounts.mainAccount(process.env).secretKey),
        http: axios, onQuote: quote => viQuoteHandler(quote), log: fileLog
    }),
    futuresEventsState: () => lsFuturesEvents?.state().state || '', futuresMinute: kisFuturesMinute,
    // 체결강도(2026-11-14): 발동 때 한 번, 한투 FHKST01010300(주식현재가 체결) tday_rltv. KRX 행은 시장 J, NXT 행은 NX.
    strength: async ({ exchange, code }) => {
        const domain = (process.env.EFRIEND_DOMAIN || '').trim(), appKey = kisAccounts.mainAccount(process.env).appKey, secretKey = kisAccounts.mainAccount(process.env).secretKey;
        if (!domain || !appKey || !secretKey) return null;
        const r = await axios.get(domain + '/uapi/domestic-stock/v1/quotations/inquire-ccnl', { params: { FID_COND_MRKT_DIV_CODE: exchange === 'NXT' ? 'NX' : 'J', FID_INPUT_ISCD: code },
            headers: { authorization: 'Bearer ' + await getEfriendAccessToken(domain, appKey, secretKey), appkey: appKey, appsecret: secretKey, tr_id: 'FHKST01010300', custtype: 'P' }, timeout: 8000 });
        const row = Array.isArray(r.data?.output) ? r.data.output[0] : null, value = Number(row?.tday_rltv);
        return String(r.data?.rt_cd) === '0' && row && Number.isFinite(value) ? { value } : null;
    },
    // 행 분석 차트(2026-11-14): 한투 FHPST01060000(주식현재가 당일시간대별체결) — hour(HHMMSS) 이전 30건, 시장 J(KRX) · NX(NXT).
    stockTrades: async ({ market, code, hour }) => {
        const domain = (process.env.EFRIEND_DOMAIN || '').trim(), appKey = kisAccounts.mainAccount(process.env).appKey, secretKey = kisAccounts.mainAccount(process.env).secretKey;
        if (!domain || !appKey || !secretKey) throw Error('한투 키 없음');
        const r = await axios.get(domain + '/uapi/domestic-stock/v1/quotations/inquire-time-itemconclusion', { params: { FID_COND_MRKT_DIV_CODE: market, FID_INPUT_ISCD: code, FID_INPUT_HOUR_1: hour },
            headers: { authorization: 'Bearer ' + await getEfriendAccessToken(domain, appKey, secretKey), appkey: appKey, appsecret: secretKey, tr_id: 'FHPST01060000', custtype: 'P' }, timeout: 8000 });
        if (String(r.data?.rt_cd) !== '0') throw Error(String(r.data?.msg1 || '응답 오류').slice(0, 60));
        // 11/14 확인: 80 ms 간격은 500(초당 한도), 300 ms는 정상. 차트 조회는 250 ms 간격.
        await new Promise(resolve => setTimeout(resolve, 250));
        return r.data.output2 || [];
    }
});
viQuoteHandler = viMonitorService.onQuote;
// 주식선물 가격제한 도달(2026-11-14 정책): 감시 월물 JX0 · JD0, 장운영 JIF, 한도 근처 월물 JC0를 LS 연결 하나에 등록한다.
// VI를 받는 서버에서 VI_FUTURES_EVENTS=on일 때만(ls-futures-events.js, futures-limit-watch.js).
const lsFuturesEvents = require('./ls-futures-events').createLsFuturesEvents({
    getToken: () => lsMarketSupplyProvider.accessToken(), directory: path.join(__dirname, 'data', 'vi-monitor'),
    registrations: () => viMonitorService.futuresRegistrations(), onEvent: event => viMonitorService.onFuturesEvent(event),
    onConnection: up => viMonitorService.onFuturesConnection(up), log: message => fileLog(message),
    enabled: () => viRealtime() && (process.env.VI_FUTURES_EVENTS || '').trim() === 'on'
});
viMonitorService.onRegistrations(() => void lsFuturesEvents.sync());
viWindowAccess.mount(app, viMonitorService);
// 대주 StopLoss (2026-11-19, docs/KIWOOM_SHORT_STOPLOSS.md): 관리자 계정만, 자동 주문은 SHORT_STOPLOSS=on인 서버에서만.
const stockIsEtf = code => concentrationChartService.isEtf(code);
const shortStopLoss = require('./short-stoploss-service').createShortStopLoss({
    isEtf: stockIsEtf,
    directory: path.join(__dirname, 'data', 'short-stoploss'), http: axios,
    getToken: () => getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim()),
    rejectToken: () => rejectMainKiwoomToken(),
    enabled: () => /^(on|true|1)$/i.test(String(process.env.SHORT_STOPLOSS || '').trim()),
    openDate: date => tradingSession.openDate(date), log: fileLog,
    // 키움 웹소켓은 앱키당 하나(2026-11-20 확인): VI 모니터의 연결에 0B · 00 · 04를 함께 등록한다. VI가 꺼진 서버는 조회만 쓴다.
    realtime: viMonitorService.sharedRealtime,
    testCodes: () => String(process.env.SHORT_STOPLOSS_WS_TEST || '').split(',').map(s => s.trim()).filter(Boolean)
});
// 추가 계좌(2026-11-21): KIWOOM_APPKEY_28 · KIWOOM_SECRETKEY_28이 있으면 그 계좌의 대주도 같은 창에서 감시한다.
// 잔고 · 주문 · 미체결 조회는 그 계좌 앱키로 하고, 실시간도 그 계좌 앱키로 자기 웹소켓을 열어
// 감시 종목 체결(0B)과 그 계좌의 주문체결 · 잔고(00 · 04)를 받는다(앱키당 웹소켓 하나 → 기본 앱키의 VI 연결과 겹치지 않음).
// 웹소켓은 자동 주문을 내는 서버(SHORT_STOPLOSS=on)에서만 연다. 다른 서버가 열면 그 서버의 연결을 끊기 때문이다.
const shortStopLossAccounts = [{ id: 'main', svc: shortStopLoss }];
const shortStopLossOn = () => /^(on|true|1)$/i.test(String(process.env.SHORT_STOPLOSS || '').trim());
// 현물 StopLoss(2026-11-29, 주문창 현물 탭): 같은 엔진(side 'spot')으로 현금 · 융자 보유분 매도. 자동 주문은 SPOT_STOPLOSS=on인 서버에서만(대주와 따로).
// 실시간은 대주와 같은 연결에 다른 그룹(기본 계좌 5, 추가 계좌 3)으로 체결(0B)을 등록하고, 주문체결(00)은 대주와 같은 그룹을 함께 쓴다.
const spotStopLossOn = () => /^(on|true|1)$/i.test(String(process.env.SPOT_STOPLOSS || '').trim());
// 진입의 실시간 이평 일봉(2026-12-13): 기본 앱키로 읽는 저장분 조회라, STOPLOSS_ACCOUNTS로 main을 뺀 시험 서버에서는 부르지 않는다(기본 앱키 토큰 발급이 오라클 토큰을 끊는다).
const entryDayMa = q => { const only = String(process.env.STOPLOSS_ACCOUNTS || '').split(',').map(s => s.trim()).filter(Boolean); return only.length && !only.includes('main') ? Promise.reject(Error('main 계좌를 뺀 시험 서버라 일봉을 조회하지 않습니다')) : dayMaService.query(q); };
// 조건 진입(2026-12-05): 매수 주문(kt10000)은 자동 청산 스위치(SPOT_STOPLOSS)와 따로 ENTRY_ORDER=on인 서버에서만 낸다. 기본 꺼짐(오라클 포함) — 실계좌 시험 전에는 켜지 않는다.
const entryOrderOn = () => /^(on|true|1)$/i.test(String(process.env.ENTRY_ORDER || '').trim());
const spotStopLossAccounts = [{ id: 'main', svc: require('./short-stoploss-service').createShortStopLoss({
    side: 'spot', directory: path.join(__dirname, 'data', 'spot-stoploss'), http: axios, isEtf: stockIsEtf,
    getToken: () => getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim()),
    rejectToken: () => rejectMainKiwoomToken(), enabled: spotStopLossOn, entryEnabled: entryOrderOn, openDate: date => tradingSession.openDate(date), log: fileLog, dayMa: entryDayMa, nxtOpenEnabled: () => true,
    realtime: viMonitorService.sharedRealtime, rtGroups: { quote: '5', account: '4' }
}) }];
for (const suffix of ['28']) {
    const appKey = (process.env['KIWOOM_APPKEY_' + suffix] || '').trim(), secretKey = (process.env['KIWOOM_SECRETKEY_' + suffix] || '').trim();
    if (!appKey || !secretKey) continue;
    const token = require('./kiwoom-key-token').createKiwoomKeyToken({ appKey, secretKey, file: path.join(__dirname, 'data', 'kiwoom-token', `token-${suffix}.json`), http: axios, log: fileLog, onToken: t => kiwoomGates.register(suffix, t) });
    kiwoomGates.onTokenRejected((key, rejected) => { if (key === suffix) token.reject(rejected); });
    const realtime = require('./kiwoom-realtime').createKiwoomRealtime({ getToken: token.get, rejectToken: token.reject, active: () => shortStopLossOn() || spotStopLossOn(), log: fileLog, label: `대주 · 현물 StopLoss ${suffix} 계좌 실시간` });
    realtime.start();
    shortStopLossAccounts.push({ id: suffix, svc: require('./short-stoploss-service').createShortStopLoss({
        directory: path.join(__dirname, 'data', 'short-stoploss-' + suffix), http: axios, isEtf: stockIsEtf, getToken: token.get, rejectToken: token.reject,
        enabled: shortStopLossOn, openDate: date => tradingSession.openDate(date), log: fileLog,
        realtime, rtGroups: { quote: '1', account: '2' }
    }) });
    spotStopLossAccounts.push({ id: suffix, svc: require('./short-stoploss-service').createShortStopLoss({
        side: 'spot', directory: path.join(__dirname, 'data', 'spot-stoploss-' + suffix), http: axios, isEtf: stockIsEtf, getToken: token.get, rejectToken: token.reject,
        enabled: spotStopLossOn, entryEnabled: entryOrderOn, openDate: date => tradingSession.openDate(date), log: fileLog, dayMa: entryDayMa, nxtOpenEnabled: () => true,
        realtime, rtGroups: { quote: '3', account: '2' }
    }) });
}
// 시험용 계좌 제한(2026-11-29): STOPLOSS_ACCOUNTS=28처럼 적으면 그 계좌만 주문창(대주 · 현물)에 두고 돌린다. 비우면 모두.
// 로컬 시험이 기본 앱키(오라클 VI 웹소켓 · 운영 계좌)로 조회 · 토큰 발급을 하지 않게 하려는 것이다.
const stopLossAccountsOnly = String(process.env.STOPLOSS_ACCOUNTS || '').split(',').map(s => s.trim()).filter(Boolean);
if (stopLossAccountsOnly.length) for (const list of [shortStopLossAccounts, spotStopLossAccounts]) {
    for (let i = list.length - 1; i >= 0; i--) if (!stopLossAccountsOnly.includes(list[i].id)) list.splice(i, 1);
    if (!list.length) throw Error(`STOPLOSS_ACCOUNTS=${process.env.STOPLOSS_ACCOUNTS}: 남는 주문창 계좌가 없습니다(main 또는 28)`);
}
if (stopLossAccountsOnly.length) fileLog(`[주문창] STOPLOSS_ACCOUNTS=${stopLossAccountsOnly.join(',')} 계좌만 둡니다`);
const shortStopLossAll = require('./short-stoploss-accounts').createShortStopLossAccounts(shortStopLossAccounts);
shortStopLossWindow.mount(app);
multiTracking.mount(app);
shortStopLossAll.mount(app, { allowed: req => req.authUser?.email === AUTH_ADMIN_EMAIL });
shortStopLossAll.start();
const spotStopLossAll = require('./short-stoploss-accounts').createShortStopLossAccounts(spotStopLossAccounts, { base: '/api/short-stoploss/spot', name: '현물 StopLoss', searchStocks: async q => (await concentrationChartService.searchStocksReady(q)).map(r => ({ code: r.code, name: r.name, market: r.etf ? 'ETF' : r.market === 'K' ? '코스피' : r.market === 'Q' ? '코스닥' : String(r.market || '') })) });
spotStopLossAll.mount(app, { allowed: req => req.authUser?.email === AUTH_ADMIN_EMAIL });
spotStopLossAll.start();
app.get('/api/market-alerts', (req, res) => res.set('Cache-Control', 'no-store').json(marketAlertService.snapshot(req.authUser.email)));
app.post('/api/market-alerts/acknowledge', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(marketAlertService.acknowledge(req.authUser.email, req.body.ids)); }
    catch (error) { res.status(error.status || 500).json({ error: '경보 확인 요청을 처리하지 못했습니다.' }); }
});
app.get('/api/market-alerts/diagnostics', (req, res) => res.set('Cache-Control', 'no-store').json(marketAlertService.diagnostics()));
const lsMarketDailyProvider = require('./ls-market-daily').createLsMarketDaily({http:axios,getToken:()=>lsMarketSupplyProvider.accessToken(),reference:chartReferenceService,
    historyDirectory: path.join(__dirname, 'data', 'daily-history', 'ls-market-flow')}); // 끝난 날 일별 수급(2026-11-22)
const lsMarketSupplyService = require('./market-supply-service').createMarketSupplyService({
    directory: path.join(__dirname, 'data', 'ls-market-supply'), minuteProvider: lsMarketSupplyProvider,
    dailyProvider: lsMarketDailyProvider,
    reference: chartReferenceService, supply: supplyService
});
const lsFuturesTestService = require('./ls-futures-test').createLsFuturesTest({
    http: axios, getToken: () => lsMarketSupplyProvider.accessToken(),
    dailyProvider: lsMarketDailyProvider,
    daytimeStore: marketSupplyService.store,
    directory: path.join(__dirname, 'data', 'ls-futures-test')
});
app.get('/api/ls-futures-test/candles', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await lsFuturesTestService.priceRange(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/ls-futures-test/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await lsFuturesTestService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
const kiwoomMarketSupplyProvider = require('./kiwoom-market-supply').createKiwoomMarketSupply({
    directory: path.join(__dirname, 'data', 'kiwoom-market-supply'), http: axios,
    getToken: () => getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY),
    reference: chartReferenceService, supply: supplyService
});
const kiwoomMarketSupplyService = require('./market-supply-service').createMarketSupplyService({
    directory: path.join(__dirname, 'data', 'kiwoom-market-supply'), minuteProvider: kiwoomMarketSupplyProvider,
    dailyProvider: kiwoomMarketSupplyProvider, reference: chartReferenceService, supply: supplyService
});
app.get('/api/kiwoom-market-supply/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await kiwoomMarketSupplyService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
const { createBrokerStockSupply } = require('./broker-stock-supply');
const kisStockSupplyService = createBrokerStockSupply({
    broker: 'kis', directory: path.join(__dirname, 'data', 'kis-supply'), http: kisSupplyHttp, supply: supplyService, log: message => fileLog(message),
    // 종목수급은 전용 계좌(_46)로 호출 · 토큰 · 실시간을 모두 받는다(없으면 기존 계좌).
    credentials: () => { const c = kisAccounts.supplyAccount(process.env); return { domain: c.domain, appKey: c.appKey, secretKey: c.secretKey }; },
    getToken: () => { const c = kisAccounts.supplyAccount(process.env); return getEfriendAccessToken(c.domain, c.appKey, c.secretKey); },
    // 실시간 구독은 계좌마다 연결 하나(41종목)라 계좌 목록만큼 연결을 열어 종목을 나눠 받는다.
    realtimeAccounts: () => kisAccounts.realtimeAccounts(process.env)
});
// 새로 등록한 종목의 프로그램 분만 LS t1637로 한 번 채운다(2026-12-13, 단일 원천의 예외). 증권사 수집이 켜진 서버에서만.
const programBackfill = require('./supply-backfill').createProgramBackfill({
    store: kisStockSupplyService.store, http: axios, getToken: () => lsMarketSupplyProvider.accessToken(),
    enabled: () => brokerCalls.collects(), log: message => fileLog(message)
});
const { createBrokerTurnoverData } = require('./broker-turnover-data');
// LS 거래대금: 지난날은 LS REST로 받아 ls-turnover에 저장한다. 비교 수집(LS 종목 수급 · 한투 거래대금 · 한투 업종 분봉)은
// 2026-11-22에 코드에서 없앴고, LS 실시간 구독(IJ_ · US3)을 열던 LS 종목 수급 소켓도 없어 실시간 전송로는 비워 둔다.
const lsTurnoverData = createBrokerTurnoverData({ broker: 'ls', directory: path.join(__dirname,'data','ls-turnover'),
    transport: { setStreams: () => {}, streamStatus: () => ({ subscribed: false, error: '', last_data_at: null }) }, http: axios, getToken: () => lsMarketSupplyProvider.accessToken() });
const { createBrokerComparisonService } = require('./broker-comparison-service');
const lsComparisonService = createBrokerComparisonService({ broker:'ls', data:lsTurnoverData, turnoverReference:turnoverService,
    concentrationReference:createConcentrationChartService({ axios:kiwoomDailyHttp, getAccessToken, marketCache, ...minuteStoreOptions }) });
app.get('/api/ls-turnover/chart', async (req,res) => {
    try { res.set('Cache-Control','no-store').json(await lsComparisonService.turnover(req.query)); }
    catch(error) { res.status(error.status || 502).json({success:false,error:error.message}); }
});
app.post('/api/ls-concentration-chart',async(req,res)=>{
    try { res.set('Cache-Control','no-store').json(await lsComparisonService.concentration(req.body,req.authUser.email)); }
    catch(error) { res.status(error.status || 502).json({success:false,error:error.message}); }
});
app.get('/api/kis-supply/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await kisStockSupplyService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
// 종목 선물 수급 card: LS t8463/t8462 investor contracts, t8406/t8405 futures candles (registered stocks).
const lsStockFuturesService = require('./ls-stock-futures').createLsStockFutures({
    http: axios, getToken: () => lsMarketSupplyProvider.accessToken(), directory: path.join(__dirname, 'data', 'ls-stock-futures'),
    supply: supplyService, log: message => fileLog(message), collects: () => stockFuturesCollect(),
    // Past 1-minute futures bars (days LS t8406 no longer serves): KIS FHKIF03020200, stock futures market JF.
    kisMinute: kisFuturesMinute
});
// 지난 분봉 미리 받기(2026-11-23, 2026-11-23 밤 사용자 결정으로 20:20로 당김): 매일 20:20 최근 60거래일의 LS 1분 거래대금(시장 · 관심 종목)과 종목 선물 1분 가격을 저장해 둔다.
// 과거 분봉 구간을 처음 열 때 서버가 증권사에서 받느라 요청마다 3~9초씩 걸리던 것을 없앤다. ls-history-prefetch.js 참고.
const lsHistoryPrefetch = require('./ls-history-prefetch').createLsHistoryPrefetch({
    turnover: (instrument, mode, dates) => lsTurnoverData.amounts(instrument, mode, dates),
    futuresCandles: input => lsStockFuturesService.candles(input),
    stocks: () => supplyService.summary().stocks || [],
    // 계속 저장이 아닌 종목은 최근 7거래일만 미리 받는다(보관은 1년이지만 받아 오는 범위는 넓히지 않는다).
    since: () => require('./supply-prune').retentionStart({ today: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), openDate: day => tradingSession.openDate(day) }),
    openDate: date => tradingSession.openDate(date), log: message => fileLog(message)
});
app.get('/api/ls-stock-futures/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await lsStockFuturesService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message, ...(error.until ? { until: error.until } : {}) }); }
});
app.get('/api/ls-stock-futures/candles', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await lsStockFuturesService.candles(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message, ...(error.until ? { until: error.until } : {}) }); }
});
// 분봉 캔들의 일봉 기준 이동평균선 재료(2026-11-24, docs/MINUTE_DAILY_MA.md): 대상 일봉의 [날짜, 시가, 종가](어제까지). 계산은 화면에서.
const dayMaService = require('./day-ma-service').createDayMaService({
    kiwoomHttp: kiwoomDailyHttp, getKiwoomToken: () => getAccessToken(process.env.KIWOOM_APPKEY, process.env.KIWOOM_SECRETKEY),
    stockFutures: lsStockFuturesService, indexFutures: lsFuturesTestService
});
app.get('/api/day-ma', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await dayMaService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/ls-market-supply/chart', async (req, res) => {
    try {
        const result = await lsMarketSupplyService.query(req.query);
        res.set('Cache-Control', 'no-store').json(result);
    } catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/market-supply/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await marketSupplyService.query(req.query)); }
    catch(error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/chart-reference', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await chartReferenceService.query(req.query)); }
    catch(error) { res.status(error.status || 502).json({error:error.message}); }
});
app.get('/api/supply/watchlist', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(supplyService.summary()); }
    catch (error) { res.status(error.status || 500).json({ success: false, error: error.message }); }
});
app.put('/api/supply/watchlist', async (req, res) => {
    try { res.json(await supplyService.configure(req.body.codes, req.body.revision, req.body.keep, req.body.themes)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/supply/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await supplyService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/supply/candles', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await supplyService.candles(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
// 체결강도 카드(2026-12-07, docs/STRENGTH_CHART.md): 키움만 쓴다(기본 앱키). 일봉 ka10047 · 분봉 ka10046 · 장중 등록 종목 ka10095. 분봉 파일은 오라클에서만 저장한다(로컬은 STRENGTH_STORE=on일 때만).
// http는 axios 기본 인스턴스라 키움 관문(앱키 · api-id별 한도)을 지난다.
// 등록 종목의 분마다 ka10095(체결강도 수집)를 전고 돌파 표의 분 기록에도 남긴다. 표에서 본 종목 · 직접 넣은 종목만, 숨긴 종목 제외(새 호출 없음, 2026-12-29).
function recordTableQuotes(rows) {
    const kstNow = new Date(Date.now() + 9 * 3600000), todayCompact = kstNow.toISOString().slice(0, 10).replaceAll('-', '');
    const minuteNow = kstNow.getUTCHours() * 60 + kstNow.getUTCMinutes();
    const wanted = new Set([...watchlistMinutes.membersOn(todayCompact), ...breakoutState.manual.map(item => item.code)]);
    if (!wanted.size) return;
    const hidden = new Set(Array.isArray(readSettingsFile()?.watchlistCustom?.hidden) ? readSettingsFile().watchlistCustom.hidden : []);
    const price = value => Math.abs(Number(String(value ?? '').replace(/[,+\s]/g, ''))) || 0;
    const ticks = [];
    for (const row of rows) {
        const code = String(row.stk_cd || '').replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '');
        if (!wanted.has(code) || hidden.has(code) || !(price(row.cur_prc) > 0) || tradeState({ dt: row.dt, today: todayCompact }) === 'stale') continue;
        ticks.push({ code, price: price(row.cur_prc), high: price(row.high_pric) || null, low: price(row.low_pric) || null, qty: row.trde_qty == null ? null : price(row.trde_qty),
            amount: row.trde_prica == null ? null : price(row.trde_prica), strength: row.cntr_str == null || row.cntr_str === '' ? null : Number(String(row.cntr_str).replace(/[+,\s]/g, '')) });
    }
    watchlistMinutes.recordTicks(todayCompact, minuteNow, ticks);
}
const strengthService = require('./strength-service').createStrengthService({ http: axios, getToken: () => getAccessToken(), onQuotes: recordTableQuotes,
    directory: path.join(__dirname, 'data', 'kiwoom-strength'), log: message => fileLog(message),
    openDate: date => tradingSession.openDate(date),
    store: process.platform !== 'win32' || /^(on|true|1)$/i.test(String(process.env.STRENGTH_STORE || '').trim()),
    keepForever: code => { try { const config = supplyService.store.config(); return [...config.stocks, ...config.archive].some(stock => stock.code === code && stock.keep); } catch { return true; } } });
app.get('/api/strength/chart', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await strengthService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.get('/api/concentration-stocks', async (req, res) => {
    try { res.json({ success: true, stocks: await concentrationChartService.searchStocksReady(req.query.q) }); }
    catch (error) { res.status(error.status || 503).json({ success: false, error: error.message }); }
});
app.get('/api/concentration-stock', async (req, res) => {
    try { res.json({ success: true, stock: await concentrationChartService.resolveStock(req.query.q) }); }
    catch (error) { res.status(error.status || 502).json({ success: false, error: error.message }); }
});
app.post('/api/concentration-chart', async (req, res) => {
    try {
        res.json(await concentrationChartService.query(req.body, req.authUser.email));
    } catch (error) {
        console.warn('[ConcentrationChart]', error.message);
        res.status(error.status || 502).json({ success: false, error: error.message });
    }
});

// 1. API 경로를 static 보다 먼저 정의 (우선순위 확보)
async function acquireCaptureBrowserSlot() {
    const deadline = Date.now() + 45000;
    while (activeBrowsers >= MAX_BROWSERS && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 500));
    if (activeBrowsers >= MAX_BROWSERS) throw new Error('브라우저 사용량이 많아 잠시 후 다시 시도해 주세요.');
    activeBrowsers++;
    return () => { activeBrowsers = Math.max(0, activeBrowsers - 1); };
}
const getCentralBanksCapture = createDailyCapture(async () => {
    const release = await acquireCaptureBrowserSlot();
    try { return await captureCentralBanks(); } finally { release(); }
});
const getInterestCharts = createInterestStore(async (onChart, onStage) => {
    const release = await acquireCaptureBrowserSlot();
    try { await captureInterestCharts(onChart, onStage); } finally { release(); }
});
app.get('/api/base-interest/charts', (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const result = getInterestCharts(req.query.force_refresh === 'true' || req.query.force_refresh === '1');
    res.status(result.status === 'loading' ? 202 : result.status === 'error' ? 502 : 200).json(result);
});
app.get('/api/central-banks/image', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const capture = await getCentralBanksCapture(req.query.force_refresh === 'true' || req.query.force_refresh === '1');
        res.setHeader('X-Capture-Date', capture.date);
        res.setHeader('X-Captured-At', capture.capturedAt);
        res.setHeader('Content-Disposition', 'inline; filename="world_central_banks.png"');
        res.type('png').send(capture.png);
    } catch (error) {
        const stage = error.captureStage || 'unknown';
        fileLog(`[Central Banks] stage=${stage}: ${error.message}`);
        const reasons = { browser: '캡처 브라우저를 실행하지 못했습니다.', navigation: 'Investing.com 페이지에 접속하지 못했습니다.', table: '중앙은행 금리 테이블을 찾지 못했습니다.', screenshot: '중앙은행 테이블 이미지 캡처에 실패했습니다.' };
        res.status(502).json({ success: false, stage, error: reasons[stage] || '중앙은행 금리 이미지를 불러오지 못했습니다.' });
    }
});

app.get('/ping', (req, res) => {
    res.send(`pong (Server Start: ${SERVER_START_TIME})`);
});

/**
 * 실시간 종목 순위 API 엔드포인트
 */
app.get('/api/lendable-status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, scan: lendableService.getStatus() });
});

app.get('/api/stock', async (req, res) => {
    console.log("🚀 [API START] /api/stock 요청 처리 시작");

    // 환경변수에서 다시 가져오기 (매 요청마다 최신값 확인용)
    const appKey = (process.env.KIWOOM_APPKEY || "").trim();
    const secretKey = (process.env.KIWOOM_SECRETKEY || "").trim();
    const efriendAppKey = kisAccounts.mainAccount(process.env).appKey;
    const efriendSecretKey = kisAccounts.mainAccount(process.env).secretKey;
    const efriendDomain = (process.env.EFRIEND_DOMAIN || "").trim();

    try {
        if (!appKey || !secretKey) {
            console.error("❌ 에러: API 키가 없습니다.");
            return res.status(500).json({
                error: "API 키가 설정되지 않았습니다. .env 파일을 확인해주세요.",
            });
        }

        // 1. Access Token 발급
        fileLog("Step 1: 토큰 발급 시도...");
        let accessToken = null;
        let efriendToken = null;
        try {
            const tokenPromises = [];
            tokenPromises.push(
                getAccessToken(appKey, secretKey).then(t => accessToken = t)
            );
            if (efriendAppKey && efriendSecretKey && efriendDomain) {
                fileLog(`[eFriend] Attempting token issuance for domain: ${efriendDomain}`);
                tokenPromises.push(
                    getEfriendAccessToken(efriendDomain, efriendAppKey, efriendSecretKey)
                        .then(t => {
                            efriendToken = t;
                            fileLog("[eFriend] Token issuance successful");
                        })
                        .catch(err => {
                            fileLog(`[eFriend] Token issuance failed: ${err.message}`);
                            if (err.response) fileLog(`[eFriend] Token Error response: ${JSON.stringify(err.response.data)}`);
                        })
                );
            } else {
                fileLog("[eFriend] Missing environment variables. Skipping eFriend API.");
            }
            await Promise.all(tokenPromises);
            console.log("✅ 토큰 발급 성공");
        } catch (tokenError) {
            console.error("❌ 키움 토큰 발급 실패:", tokenError.message);
            return res.status(500).json({
                success: false,
                error: tokenError.message,
                phase: "token_issuance"
            });
        }

        // 1.1 토큰 유효성 체크 추가 (디버그용)
        if (!accessToken) {
            console.error("❌ 에러: 발급된 핵심 토큰이 null입니다.");
            return res.status(500).json({ success: false, error: "Token issuance returned null" });
        }

        // 2. 실시간종목조회순위 API 호출 (전체 순위를 먼저 가져옴) 및 eFriend 호출 병렬
        console.log("Step 2: 전체 종목 순위(Global Rank) 및 eFriend 조회 중...");

        // ka00198 qry_tp: 1:1분, 2:10분, 3:1시간, 4:당일 누적, 5:30초 (키움 가이드), chosen on the 실시간 조회 순위 table.
        const rawQryTp = String(req.query.qry_tp || "1");
        const qryTp = ["1", "2", "3", "4", "5"].includes(rawQryTp) ? rawQryTp : "1";
        // kiwoom=0: only the 대주가능 종목 [한투] table refreshes (trading tab auto refresh); 실시간 조회 순위 [키움] keeps its own cycle.
        const includeRanking = req.query.kiwoom !== '0';
        const includeEtf = req.query.etf === '1'; // 순위 목록의 'ETF 포함'

        let totalResp = null;
        let efriendStocks = [];
        let efriendScanStatus = null;
        const dataPromises = [];

        if (includeRanking) dataPromises.push(
            axios.post(
                "https://api.kiwoom.com/api/dostk/stkinfo",
                {
                    "qry_tp": qryTp,
                    "mrkt_tp": "000",
                    "sort_tp": "1",
                    "trde_qty_tp": "0000",
                    "stk_cnd": "0",
                    "crd_cnd": "0",
                    "stex_tp": "1"
                },
                {
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${accessToken}`,
                        "api-id": "ka00198",
                    },
                    timeout: 5000
                }
            ).then(r => totalResp = r)
        );

        if (efriendToken) {
            dataPromises.push(lendableService.getStocks({
                domain: efriendDomain, appkey: efriendAppKey, appsecret: efriendSecretKey,
                getToken: () => getEfriendAccessToken(efriendDomain, efriendAppKey, efriendSecretKey)
            }, { refresh: req.query.efriend_refresh !== '0' }).then(items => {
                efriendStocks = items;
                efriendScanStatus = lendableService.getStatus();
            }));
        }

        await Promise.all(dataPromises);

        if (efriendToken) {
            efriendStocks = await getLendableView({
                key: JSON.stringify([efriendDomain, efriendAppKey, efriendSecretKey]),
                stocks: efriendStocks, scan: efriendScanStatus,
                enrich: async (efriendStocks) => {
                    // --- 2.5 eFriend 현재가(등락률) 일괄 조회 ---
                    if (efriendToken && efriendStocks.length > 0) {
                        console.log(`Step 2.5: eFriend ${efriendStocks.length}개 종목 현재가(등락률) 조회 시작...`);
                        // 30종목씩 한투 멀티 시세(FHKST11300006)로 받고 ETN · 빠진 종목만 단건 조회(lendable-prices.js).
                        const priceRun = await fillLendablePrices({ stocks: efriendStocks, get: (url, options) => kisHttp.get(url, options), domain: efriendDomain, log: message => fileLog(message),
                            headers: tr => ({ "content-type": "application/json; charset=utf-8", "authorization": `Bearer ${efriendToken}`, "appkey": efriendAppKey, "appsecret": efriendSecretKey, "tr_id": tr, "custtype": "P" }) });
                        console.log(`Step 2.5: 멀티 시세 ${priceRun.multiCalls}회(실패 ${priceRun.multiFailures}) · 단건 ${priceRun.singleCalls}회`);
                        console.log("Step 2.5: eFriend 현재가 조회 완료. 등락률, 현재가 병합됨.");
                        // Check record for the NXT pre-market change rate (UN since 2026-11-07): how many rows got a
                        // non-zero rate. At most one line per 5 minutes, data/lendable-rates/YYYY-MM-DD.jsonl.
                        try {
                            const at = Date.now(), day = new Date(at + 9 * 3600000).toISOString().slice(0, 10);
                            if (at - (global.__lendableRateLogAt || 0) >= 300000) {
                                global.__lendableRateLogAt = at;
                                const rated = efriendStocks.filter(s => Number.isFinite(Number(s.prdy_ctrt)) && Number(s.prdy_ctrt) !== 0);
                                const dir = path.join(__dirname, 'data', 'lendable-rates'); fs.mkdirSync(dir, { recursive: true });
                                fs.appendFileSync(path.join(dir, day + '.jsonl'), JSON.stringify({ at: new Date(at + 9 * 3600000).toISOString().slice(11, 19), count: efriendStocks.length,
                                    withRate: rated.length, sample: efriendStocks.slice(0, 5).map(s => [String(s.pdno || '').trim(), s.prdy_ctrt, s.stck_prpr]) }) + '\n');
                            }
                        } catch {}
                    }

                    // 대주가능 목록의 종목 데이터는 eFriend에서 유지하고, 시장구분은
                    // 거래대금 상위와 동일하게 Kiwoom ka10100 정보만 사용한다.
                    let marketLookupCount = 0;
                    for (const stock of efriendStocks) {
                        const stockCode = String(stock.pdno || '').trim().replace(/[^0-9a-zA-Z]/g, '').replace(/_AL$/i, '');
                        if (!stockCode) continue;

                        const cachedMarket = marketCache[stockCode] || marketCache[`${stockCode}_AL`];
                        // 2026-12-30: ETF 등 0 · 10이 아닌 코드도 한 번 알아낸 종목은 다시 묻지 않는다(전에는 0 · 10만 저장해 ETF를 갱신마다 ka10100으로 다시 물었다). 표시용 시장(mkt_type)은 0 · 10일 때만 정한다.
                        if (cachedMarket && cachedMarket.code != null && String(cachedMarket.code) !== '') {
                            if (['0', '10'].includes(String(cachedMarket.code))) {
                                stock.mkt_type = ['K', 'Q'].includes(cachedMarket.type)
                                    ? cachedMarket.type
                                    : resolveKiwoomMarketType(cachedMarket, String(cachedMarket.code) === '0' ? 'K' : 'Q');
                            }
                            continue;
                        }

                        try {
                            if (!isStockCode(stockCode)) throw new Error('종목 코드 모양이 아니라 시장구분(ka10100)을 묻지 않음: ' + stockCode);
                            const basicInfoResponse = await axios.post(
                                'https://api.kiwoom.com/api/dostk/stkinfo',
                                { stk_cd: stockCode },
                                {
                                    headers: {
                                        'Content-Type': 'application/json',
                                        'Authorization': `Bearer ${accessToken}`,
                                        'api-id': 'ka10100'
                                    },
                                    timeout: 3000
                                }
                            );
                            const basicInfo = basicInfoResponse.data || {};
                            const marketCode = String(basicInfo.marketCode || basicInfo.mkt_cd || '');
                            if (['0', '10'].includes(marketCode)) {
                                const marketType = resolveKiwoomMarketType(basicInfo, marketCode === '0' ? 'K' : 'Q');
                                stock.mkt_type = marketType;
                                marketCache[stockCode] = {
                                    ...(marketCache[stockCode] || {}),
                                    type: marketType,
                                    code: marketCode
                                };
                                marketLookupCount++;
                            } else if (marketCode !== '') {
                                marketCache[stockCode] = { ...(marketCache[stockCode] || {}), type: '?', code: marketCode }; // ETF 등: 다음부터 묻지 않는다
                                marketLookupCount++;
                            }
                        } catch (err) {
                            fileLog(`[Warning] eFriend ka10100 failed for ${stockCode}: ${err.message}`);
                        }

                        // 종목 수가 많을 때 Kiwoom API 요청이 몰리지 않도록 간격을 둔다.
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                    console.log(`Step 4.5: eFriend 시장구분 조회 완료 (${marketLookupCount}개 ka10100 조회, KIS 시장명 미사용)`);

                }
            });
        }

        // 상세 로그 추가: 응답 본문 전체 확인
        if (includeRanking) console.log("DEBUG: ka00198 Full Response Data:", JSON.stringify(totalResp.data, null, 2));

        const stocks = includeRanking ? (totalResp.data.item_inq_rank || []) : [];
        if (includeRanking) fileLog(`[Rank] /api/stock ka00198 received ${stocks.length} items (return_code=${totalResp.data.return_code ?? 'n/a'})`);

        // 토큰 에러 발생 시 캐시 초기화
        if (includeRanking && (totalResp.data.return_code === 3 || (totalResp.data.return_msg && totalResp.data.return_msg.includes("Token이 유효하지 않습니다")))) {
            console.warn("⚠️ 토큰 만료/유효하지 않음 감지. 캐시를 초기화합니다.");
            rejectMainKiwoomToken();
        }

        // 3. (삭제됨) 코스닥 상위 리스트 확보 로직 제거
        // 사용자가 marketName 기반 판별을 원함. 아래 loop 내부에서 ka10100 결과를 사용.

        console.log(`📊 수신된 전체 종목: ${stocks.length}개`);
        if (stocks.length > 0) {
            console.log("Ranking Item Sample (Global #1):", JSON.stringify(stocks[0], null, 2));
        }

        // ka10007 (시세표성정보요청) API를 사용하여 정확한 당일 누적 거래대금(trde_prica)을 가져옴
        console.log("Step 4: 종목별 상세 거래대금(ka10007) 조회 및 시장별 보정 시작...");
        const enrichedStocks = [];
        // 거래대금은 ka10095 한 번으로 받는다(2026-12-08: 종목마다 ka10007을 부르면 키움 관문 초당 4건에 걸려 20종목에 5초). 빠진 종목만 ka10007.
        const batchAmounts = new Map();
        const batchStrengths = new Map(); // 같은 응답의 체결강도(cntr_str, 통합)
        const batchCaps = new Map(); // 같은 응답의 시가총액(mac, 억원)
        if (stocks.length) {
            try {
                const quotes = await kiwoomQuotes.read(stocks.map(stock => stock.stk_cd), '_AL', accessToken);
                for (const [code, row] of quotes) {
                    const amount = parseInt(row.trde_prica, 10);
                    if (Number.isFinite(amount)) batchAmounts.set(code, amount);
                    batchStrengths.set(code, row.cntr_str);
                    batchCaps.set(code, row.mac); logMarketCapSample(row);
                }
            } catch (e) {
                fileLog(`[Warning] /api/stock ka10095 일괄 조회 실패, 개별 조회로 전환: ${e.message}`);
            }
        }

        const chunkSize = 1; // 429 에러 방지를 위해 1로 하향 (사용자 확인 완료)
        for (let i = 0; i < stocks.length; i += chunkSize) {
            const chunk = stocks.slice(i, i + chunkSize);
            // console.log(`Processing chunk ${i / chunkSize + 1} / ${Math.ceil(stocks.length / chunkSize)}...`);

            let called = false; // 증권사를 부른 때만 간격을 둔다
            const chunkPromises = chunk.map(async (stock) => {
                const cleanCd = (stock.stk_cd || "").replace(/[^0-9a-zA-Z]/g, '');
                let marketType = null; // 시장구분 조회 실패 시 쏠림율 계산 불가
                let trdeAmtMillion = 0;

                try {
                    // 0. 이름 기반 필터링 (최우선 및 비용 없음)
                    if (rankEtf.nameExcluded(stock.stk_nm, includeEtf)) return null;
                    let etf = false;

                    // 1. 주식기본정보요청 (ka10100) - 시장구분 (marketName)
                    const cachedMarket = marketCache[stock.stk_cd];
                    if (cachedMarket && cachedMarket.code != null && String(cachedMarket.code) !== '') {
                        const cached = cachedMarket;
                        // 시장코드 필터링 (0, 10만 허용)
                        if (!rankEtf.allowed(cached.code, includeEtf)) {
                            return null;
                        }
                        etf = rankEtf.isEtf(cached.code);
                        marketType = etf ? 'K' : ['K', 'Q'].includes(cached.type) ? cached.type : resolveKiwoomMarketType(cached, marketType);
                    } else {
                        called = true;
                        try {
                            if (!isStockCode(String(stock.stk_cd || '').replace(/_(AL|NX)$/i, ''))) throw new Error('종목 코드 모양이 아니라 시장구분(ka10100)을 묻지 않음: ' + String(stock.stk_cd || '').replace(/_(AL|NX)$/i, ''));
                            const basicInfoResponse = await axios.post(
                                "https://api.kiwoom.com/api/dostk/stkinfo",
                                { "stk_cd": stock.stk_cd },
                                {
                                    headers: {
                                        "Content-Type": "application/json",
                                        "Authorization": `Bearer ${accessToken}`,
                                        "api-id": "ka10100",
                                    },
                                    timeout: 3000
                                }
                            );
                            const basicInfo = basicInfoResponse.data;
                            const mktCode = String(basicInfo.marketCode || basicInfo.mkt_cd || "");

                            // marketCode 필터링 (0:KOSPI, 10:KOSDAQ)
                            if (!rankEtf.allowed(mktCode, includeEtf)) {
                                fileLog(`[Filter] Excluding ${stock.stk_nm} (${stock.stk_cd}) - marketCode: ${mktCode}`);
                                marketCache[stock.stk_cd] = { type: '?', code: mktCode };
                                return null;
                            }

                            etf = rankEtf.isEtf(mktCode);
                            marketType = etf ? 'K' : resolveKiwoomMarketType(basicInfo, marketType);
                            marketCache[stock.stk_cd] = { type: marketType, code: mktCode };
                        } catch (e) {
                            fileLog(`[Warning] ka10100 failed for ${stock.stk_nm}: ${e.message}`);
                        }
                    }

                    // 2. 거래대금: 일괄 조회 값, 없으면 종목별상세거래대금 (ka10007)
                    if (batchAmounts.has(stock.stk_cd)) trdeAmtMillion = batchAmounts.get(stock.stk_cd);
                    else {
                        called = true;
                        try {
                            const detailResponse = await axios.post(
                                "https://api.kiwoom.com/api/dostk/mrkcond",
                                { "stk_cd": `${stock.stk_cd}_AL` },
                                {
                                    headers: {
                                        "Content-Type": "application/json",
                                        "Authorization": `Bearer ${accessToken}`,
                                        "api-id": "ka10007",
                                    },
                                    timeout: 3000
                                }
                            );
                            const detail = detailResponse.data;
                            trdeAmtMillion = parseInt(detail.trde_prica) || 0;
                        } catch (e) {
                            // ignore
                        }
                    }

                    return {
                        ...stock,
                        bigd_rank: stock.bigd_rank || stock.rank || 0,
                        base_comp_chgr: stock.base_comp_chgr || stock.flu_rt || stock.fluc_rt || stock.prdy_ctrt || '0',
                        mkt_type: marketType, // Explicit market type from ka10100
                        cntr_str: batchStrengths.get(stock.stk_cd) ?? null,
                        mkt_cap: batchCaps.get(stock.stk_cd) ?? null,
                        etf,
                        trde_amt: trdeAmtMillion // 기존 로직 호환 (클라이언트가 /100 할수도, 확인 필요. 일단 ka10007은 백만단위 trde_prica 리턴함. 클라이언트에서 그대로 쓰도록 수정했으니 여기선 *100 안하고 그대로 줘야함? 아님 클라이언트가 백만단위 기대?)
                        // [Fix] 클라이언트 renderTable: const trdeAmtMillion = trdeAmtNum; (백만단위 그대로 사용)
                        // ka10007 trde_prica: "누적거래대금(백만)"
                        // 따라서 여기서 백만 단위 그대로 리턴.
                        // 하지만 기존 코드: `trde_amt` field used. `stock` object has `trde_amt`.
                        // We are overriding it. Let's just return trdeAmtMillion.
                    };
                } catch (err) {
                    return { ...stock, mkt_type: null };
                }
            });

            const processed = await Promise.all(chunkPromises);
            // null(필터링된 항목) 제외하고 추가
            enrichedStocks.push(...processed.filter(p => p !== null));

            // API 부하 조절을 위한 대기 시간 (100ms 지연)
            if (called) await new Promise(resolve => setTimeout(resolve, 100));
        }

        const { items: watchStocksWithConcentration } = includeRanking ? await addConcentrationRates(enrichedStocks, accessToken, 'trde_amt') : { items: null };
        if (Array.isArray(watchStocksWithConcentration) && watchStocksWithConcentration.length) {
            const programs = await programNetBuy.read(watchStocksWithConcentration.map(item => String(item.stk_cd || '').replace(/_(AL|NX)$/i, '')), accessToken, '_AL', 0, 1);
            for (const item of watchStocksWithConcentration) item.prm_netprps_amt = programs.get(String(item.stk_cd || '').replace(/_(AL|NX)$/i, '')) ?? null;
            stockThemes.attach(watchStocksWithConcentration, item => String(item.stk_cd || '').replace(/_(AL|NX)$/i, ''));
        }
        stockThemes.attach(efriendStocks, item => String(item.pdno || '').trim());


        console.log("Step 5: 데이터 보정 및 병합 완료");
        fileLog(`[Rank] /api/stock response counts: kiwoom=${enrichedStocks.length}, efriend=${efriendStocks.length}`);
        if (includeRanking && req.authUser?.isAdmin) multiTracking.setRank('views', watchStocksWithConcentration);
        res.json({
            success: true,
            data: {
                kiwoom: watchStocksWithConcentration,
                efriend: efriendStocks,
                efriend_scan: efriendScanStatus
            },
            server_time: new Date().toISOString(),
            start_time: SERVER_START_TIME
        });

    } catch (error) {
        const errorData = error.response?.data;
        console.error("❌ 최종 에러 발생:", errorData || error.message);
        res.status(500).json({
            success: false,
            error: error.message,
            details: errorData || null,
            phase: "data_fetching"
        });
    }
});

/**
 * 전일동시간대비 거래대금상위(ka10032) API 엔드포인트
 */
async function transactionRankHandler(req, res) {
    console.log("🚀 [API START] /api/transaction_rank 요청 처리 시작");

    const appKey = (process.env.KIWOOM_APPKEY || "").trim();
    const secretKey = (process.env.KIWOOM_SECRETKEY || "").trim();

    // 파라미터 추출 (기본값 설정)
    const mrkt_tp = req.query.mrkt_tp || "000"; // 000:전체, 001:코스피, 101:코스닥
    const stex_tp = req.query.stex_tp || "3";   // 1:KRX, 2:NXT, 3:통합
    const includeEtf = req.query.etf === '1';     // 'ETF 포함'

    try {
        if (!appKey || !secretKey) {
            return res.status(500).json({ error: "API 키 설정 필요" });
        }

        let accessToken = await getAccessToken(appKey, secretKey);

        console.log(`Step 2: 거래대금상위 조회 (mrkt_tp=${mrkt_tp}, stex_tp=${stex_tp})...`);
        const response = await axios.post(
            "https://api.kiwoom.com/api/dostk/rkinfo", // Correct URI for ka10032 based on user input
            {
                "mrkt_tp": mrkt_tp,
                "stex_tp": stex_tp,
                "mang_stk_incls": "0", // 고정값
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${accessToken}`,
                    "api-id": "ka10032",
                },
                timeout: 5000
            }
        );

        if (response.data.return_code != null && Number(response.data.return_code) !== 0) {
            throw new Error(response.data.return_msg || '거래대금 조회 실패');
        }

        // 상세 로그 추가: 응답 본문 전체 확인
        console.log("DEBUG: ka10032 Full Response Data:", JSON.stringify(response.data, null, 2));

        // ka10032 returns data in 'trde_prica_upper'
        const rawItems = response.data.trde_prica_upper || response.data.output || [];
        fileLog(`[Rank] /api/transaction_rank ka10032 received ${rawItems.length} items (return_code=${response.data.return_code ?? 'n/a'})`);

        // 토큰 에러 발생 시 캐시 초기화
        if (response.data.return_code === 3 || (response.data.return_msg && response.data.return_msg.includes("Token이 유효하지 않습니다"))) {
            console.warn("⚠️ 토큰 만료/유효하지 않음 감지. 캐시를 초기화합니다.");
            rejectMainKiwoomToken();
        }

        // 필터링 후 20개가 모일 때까지 순위 순서대로 후보를 확인한다.
        const targetCount = 20;
        const candidateItems = rawItems;
        // Market Enrichment
        console.log(`Step 3: 거래대금상위 시장구분(ka10100) 보정 시작 (${candidateItems.length}/${rawItems.length}개)...`);
        const enrichedItems = [];
        const chunkSize = 1; // 429 에러 방지를 위해 1로 하향

        for (let i = 0; i < candidateItems.length && enrichedItems.length < targetCount; i += chunkSize) {
            const chunk = candidateItems.slice(i, i + chunkSize);
            let called = false; // 캐시만 본 종목은 기다리지 않는다(2026-12-08: 후보마다 100ms씩 쉬어 3~4초 걸렸다)
            const chunkPromises = chunk.map(async (item) => {
                let marketType = null; // 시장구분 조회 실패 시 쏠림율 계산 불가
                const stockCode = (item.stk_cd || "").replace(/_AL$/, "");

                try {
                    // 0. 이름 기반 필터링 (최우선)
                    if (rankEtf.nameExcluded(item.stk_nm, includeEtf)) return null;
                    let etf = false;

                    // 1. 시장구분 및 marketCode 필터링 (캐시 확인)
                    const cachedMarket = marketCache[stockCode];
                    if (cachedMarket && cachedMarket.code != null && String(cachedMarket.code) !== '') {
                        const cached = cachedMarket;
                        if (!rankEtf.allowed(cached.code, includeEtf)) {
                            return null;
                        }
                        etf = rankEtf.isEtf(cached.code);
                        marketType = etf ? 'K' : ['K', 'Q'].includes(cached.type) ? cached.type : resolveKiwoomMarketType(cached, marketType);
                    } else {
                        // 캐시에 없는 경우, 정확한 필터링을 위해 무조건 ka10100 호출
                        // (KODEX 등이 marketCode 0으로 들어오는 경우를 거르기 위함)
                        called = true;
                        try {
                            if (!isStockCode(stockCode)) throw new Error('종목 코드 모양이 아니라 시장구분(ka10100)을 묻지 않음: ' + stockCode);
                            const basicInfoResponse = await axios.post(
                                "https://api.kiwoom.com/api/dostk/stkinfo",
                                { "stk_cd": stockCode },
                                {
                                    headers: {
                                        "Content-Type": "application/json",
                                        "Authorization": `Bearer ${accessToken}`,
                                        "api-id": "ka10100",
                                    },
                                    timeout: 3000
                                }
                            );
                            const basicInfo = basicInfoResponse.data;
                            const mktCode = String(basicInfo.marketCode || basicInfo.mkt_cd || "");

                            // marketCode 필터링 (0: KOSPI, 10: KOSDAQ)
                            if (!rankEtf.allowed(mktCode, includeEtf)) {
                                marketCache[stockCode] = { type: '?', code: mktCode };
                                return null;
                            }

                            etf = rankEtf.isEtf(mktCode);
                            marketType = etf ? 'K' : resolveKiwoomMarketType(basicInfo, marketType);
                            marketCache[stockCode] = { type: marketType, code: mktCode };
                        } catch (e) {
                            // API 실패 시엔 이름 필터링만 적용된 채로 진행 (최소한의 안전장치)
                        }
                    }

                    return {
                        ...item,
                        mkt_type: marketType,
                        etf,
                        fluc_rt: item.flu_rt,
                        trde_amt: item.trde_prica,
                    };
                } catch (err) {
                    return null;
                }
            });

            const processed = await Promise.all(chunkPromises);
            enrichedItems.push(...processed.filter(p => p !== null));

            // 증권사를 부른 때만 미세 지연 추가
            if (called) await new Promise(resolve => setTimeout(resolve, 100));
        }

        // 체결강도: ka10032에는 없어 표의 종목(20개 이하)을 ka10095 한 번으로 받는다. 거래소 선택(KRX · NXT · 통합)과 같은 시세를 쓴다.
        // 실패해도 표는 보여 주고 체결강도 칸만 비운다.
        const bareCode = value => String(value || '').replace(/_(AL|NX)$/i, '');
        const exchangeSuffix = { '1': '', '2': '_NX' }[stex_tp] ?? '_AL';
        const marketCaps = new Map(); // 같은 ka10095 응답의 시가총액(mac, 억원)
        const readStrengths = async () => {
            const strengths = new Map();
            if (!enrichedItems.length) return strengths;
            try {
                const quotes = await kiwoomQuotes.read(enrichedItems.map(item => bareCode(item.stk_cd)), exchangeSuffix, accessToken);
                for (const [code, row] of quotes) { strengths.set(code, row.cntr_str); marketCaps.set(code, row.mac); logMarketCapSample(row); }
            } catch (e) {
                fileLog(`[Warning] /api/transaction_rank 체결강도(ka10095) 조회 실패: ${e.message}`);
            }
            return strengths;
        };
        const [{ items: withConcentration, marketTurnover }, strengths, programs] = await Promise.all([addConcentrationRates(enrichedItems, accessToken, 'trde_amt'), readStrengths(),
            programNetBuy.read(enrichedItems.map(item => bareCode(item.stk_cd)), accessToken, exchangeSuffix, 0, 1)]);
        const dataWithConcentration = stockThemes.attach(withConcentration.map(item => ({ ...item, cntr_str: strengths.get(bareCode(item.stk_cd)) ?? null, mkt_cap: marketCaps.get(bareCode(item.stk_cd)) ?? null, prm_netprps_amt: programs.get(bareCode(item.stk_cd)) ?? null })), item => bareCode(item.stk_cd));
        // NH trade value unit check: 삼성전자 in this table (million KRW) against NH, once per 10 minutes.
        void viMonitorService.checkSamsungAmount(dataWithConcentration.find(item => String(item.stk_cd).startsWith('005930'))?.trde_prica);

        fileLog(`[Rank] /api/transaction_rank response counts: items=${dataWithConcentration.length}`);
        if (req.authUser?.isAdmin) multiTracking.setRank('turnover', dataWithConcentration); // 다른 사용자의 조회 조건이 관리자 창의 순위를 바꾸지 않게

        res.json({
            success: true,
            items: dataWithConcentration,
            market_turnover: marketTurnover,
            server_time: new Date().toISOString()
        });

    } catch (error) {
        console.error("❌ ka10032 에러:", error.message);
        res.status(500).json({
            success: false,
            error: error.message,
            details: error.response?.data || null
        });
    }
}
app.get('/api/transaction_rank', transactionRankHandler);

/**
 * 관심종목 그룹 리스트(ka01300) API 엔드포인트
 */
app.get('/api/watchlist_groups', async (req, res) => {
    console.log("🚀 [API START] /api/watchlist_groups 요청 처리 시작");

    const appKey = (process.env.KIWOOM_APPKEY || "").trim();
    const secretKey = (process.env.KIWOOM_SECRETKEY || "").trim();

    try {
        if (!appKey || !secretKey) {
            return res.status(500).json({ error: "API 키 설정 필요" });
        }

        let accessToken = await getAccessToken(appKey, secretKey);

        const response = await axios.post(
            "https://api.kiwoom.com/api/dostk/watchlist",
            {},
            {
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${accessToken}`,
                    "api-id": "ka01300",
                    "cont-yn": "n",
                    "next-key": "n"
                },
                timeout: 5000
            }
        );

        console.log("DEBUG: ka01300 Full Response Data:", JSON.stringify(response.data, null, 2));

        if (response.data.return_code === 3 || (response.data.return_msg && response.data.return_msg.includes("Token이 유효하지 않습니다"))) {
            console.warn("⚠️ 토큰 만료/유효하지 않음 감지. 캐시를 초기화합니다.");
            rejectMainKiwoomToken();
        }

        if (response.data.return_code !== 0 && response.data.return_code !== undefined) {
            console.error(`❌ ka01300 에러 [${response.data.return_code}]: ${response.data.return_msg}`);
            return res.status(400).json({
                success: false,
                error: response.data.return_msg || `키움 그룹조회 실패 (${response.data.return_code})`,
                return_code: response.data.return_code
            });
        }

        let rawGroups = [];
        if (Array.isArray(response.data)) {
            rawGroups = response.data;
        } else if (Array.isArray(response.data.grp_list)) {
            rawGroups = response.data.grp_list;
        } else if (Array.isArray(response.data.item)) {
            rawGroups = response.data.item;
        } else if (Array.isArray(response.data.items)) {
            rawGroups = response.data.items;
        } else if (Array.isArray(response.data.data)) {
            rawGroups = response.data.data;
        } else if (Array.isArray(response.data.output)) {
            rawGroups = response.data.output;
        } else if (Array.isArray(response.data.output1)) {
            rawGroups = response.data.output1;
        } else {
            for (const key of Object.keys(response.data)) {
                if (Array.isArray(response.data[key])) {
                    rawGroups = response.data[key];
                    break;
                }
            }
        }

        const groups = rawGroups.map(g => ({
            // 키움 ka01300 실제 응답은 {rtcd, nofi:[{gcod, name}]} (2026-12-23 서버 기록으로 확인)
            grp_id: g.gcod || g.arn_grp_id || g.grp_id || g.group_id || g.id || '',
            grp_nm: g.name || g.arn_grp_nm || g.grp_nm || g.group_name || (g.gcod || g.arn_grp_id || g.grp_id || '')
        })).filter(g => g.grp_id);

        res.json({
            success: true,
            groups,
            server_time: new Date().toISOString()
        });
    } catch (error) {
        console.error("❌ ka01300 에러:", error.message);
        res.status(500).json({
            success: false,
            error: error.message,
            details: error.response?.data || null
        });
    }
});

// 멀티 차트(전고 돌파 종목 차트) 공용 상태(2026-12-27): 전고 돌파 표와 멀티 차트 창이 같은 날짜 · 종목을 본다. 서버 메모리에 두고(재시작하면 오늘 표),
// 두 화면이 몇 초마다 읽어 맞춘다. 표 결과는 마지막으로 계산한 것을 서버가 기억해 멀티 차트 창이 증권사를 따로 부르지 않는다.
// candle(분봉 크기 '1' · '2' · '3' · '5' · '10'): 멀티 차트 창의 분봉과 전고 돌파 표의 분봉 드롭다운이 같은 값을 쓴다(2026-12-29). 값은 설정 파일 multiTracking.candle에 저장된다.
// params.amount: '거래대금 돌파' 체크 상태(표 조회가 알려 준다).
const breakoutState = { date: '', rev: 0, candle: '', params: { grp: '074', days: 10, etf: false, amount: false }, live: new Map(), members: new Map(), manual: [], manualDay: '',
    // 새로 잡힌 종목(2026-12-29): 표를 계산할 때 서버가 한 곳에서 판정 · 기억해 전고 돌파 표와 멀티 차트가 같이 깜박이고 같이 멈춘다(new-alert.js)
    alerts: require('./new-alert').createBoard(() => { breakoutState.rev++; }) };
// 표가 그룹 · 기간(일수) · ETF · 거래대금 돌파를 바꿔 조회하면 멀티 차트 창이 그 변화를 알아채도록 rev를 올린다(2026-12-29).
// 과거 날짜는 목록을 바로 계산하니 바로 올리고, 오늘 표는 새 설정의 결과가 저장된 뒤에 올린다(그 전에는 "다시 조회하는 중" 안내만 보이므로).
function breakoutParamsChanged(next) {
    const old = breakoutState.params, changed = old.grp !== next.grp || old.days !== next.days || old.etf !== next.etf || old.amount !== next.amount;
    breakoutState.params = next;
    return changed;
}
const breakoutChart = (() => {
    const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const bump = () => { breakoutState.rev++; };
    const custom = () => { try { const value = readSettingsFile()?.watchlistCustom; return { hidden: Array.isArray(value?.hidden) ? value.hidden : [], order: Array.isArray(value?.order) ? value.order : [] }; } catch { return { hidden: [], order: [] }; } };
    function view() {
        if (breakoutState.date && breakoutState.date >= today()) { breakoutState.date = ''; bump(); }
        if (breakoutState.manualDay !== today()) { breakoutState.manual = []; breakoutState.manualDay = today(); }
        return { date: breakoutState.date, rev: breakoutState.rev, ...breakoutState.params, candle: candle() };
    }
    // 분봉 크기: 처음 읽을 때 설정 파일에 저장된 값을 가져온다(없으면 3분).
    const CANDLES = ['1', '2', '3', '5', '10'];
    function candle() {
        if (!breakoutState.candle) { let saved = ''; try { saved = String(readSettingsFile()?.multiTracking?.candle || ''); } catch { /* 기본값 */ } breakoutState.candle = CANDLES.includes(saved) ? saved : '3'; }
        return breakoutState.candle;
    }
    function setCandle(value) {
        const text = String(value || '');
        if (!CANDLES.includes(text)) throw Object.assign(new Error('분봉 크기가 올바르지 않습니다.'), { status: 400 });
        if (text !== candle()) {
            breakoutState.candle = text;
            const settings = readSettingsFile();
            if (settings && Object.keys(settings).length) writeJsonAtomically(SETTINGS_FILE, { ...settings, multiTracking: { ...(settings.multiTracking || {}), candle: text } });
            bump();
        }
        return view();
    }
    function setDate(value) {
        const text = String(value || '');
        if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw Object.assign(new Error('날짜 형식이 올바르지 않습니다.'), { status: 400 });
        const next = text && text < today() ? text : '';
        if (next !== breakoutState.date) { breakoutState.date = next; bump(); }
        return view();
    }
    async function list() {
        const current = view(), { grp, days, etf, amount } = breakoutState.params, size = candle();
        let items = [], source = 'live', message = '', alerts = [];
        if (current.date) {
            const members = breakoutState.members.get(grp);
            if (!members) message = '전고 돌파 표를 한 번 조회한 뒤에 볼 수 있습니다.';
            else {
                const token = await getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim());
                const result = await watchlistPastResult({ rawItems: members, grpId: grp, highDays: days, includeEtf: etf, day: current.date.replaceAll('-', ''), accessToken: token, amount, candle: size });
                items = result.items || []; source = result.source;
            }
        } else {
            const key = watchlistSnapshotKey(grp, days, etf, amount, size), live = breakoutState.live.get(key);
            alerts = breakoutState.alerts?.codes(key, today().replaceAll('-', '')) || []; // 새로 잡힌 종목(2026-12-29): 표가 판정해 둔 것을 그대로 쓴다
            if (live) items = live.items; else message = amount ? '거래대금 돌파 표를 이 분봉 크기로 다시 조회하는 중입니다(전고 돌파 표가 열려 있어야 합니다).' : '전고 돌파 표를 한 번 조회한 뒤에 볼 수 있습니다.';
        }
        const { hidden, order } = custom(), hide = new Set(hidden);
        const position = code => { const index = order.indexOf(code); return index < 0 ? Infinity : index; };
        const table = items.filter(item => !hide.has(item.stk_cd)).map((item, index) => ({ item, index })).sort((a, b) => position(a.item.stk_cd) - position(b.item.stk_cd) || a.index - b.index).map(({ item }) => item);
        // 테마는 표를 받을 때 붙은 값이 아니라 지금 저장된 값을 쓴다(멀티 차트에서 바꾼 테마가 바로 보이게, 2026-12-28)
        const themes = stockThemes.all();
        // detected: 표가 이 종목을 처음 잡은 분(KST 분, 거래대금 돌파는 돌파한 분봉의 시작 분과 크기). 멀티 차트가 그 지점을 표시한다(2026-12-29).
        const detectedOf = item => { if (item.amount_bar && Number.isFinite(item.amount_bar.minute)) return { minute: item.amount_bar.minute, size: item.amount_bar.size || 1, kind: 'amount' }; const at = Date.parse(item.breakout_at || ''); if (!Number.isFinite(at)) return null; const kst = new Date(at + 9 * 3600000); return { minute: kst.getUTCHours() * 60 + kst.getUTCMinutes(), size: 1, kind: 'high' }; };
        const stocks = table.map(item => ({ code: item.stk_cd, name: item.stk_nm || item.stk_cd, market: item.mkt_type || '', theme: themes[item.stk_cd] || '', manual: false, detected: detectedOf(item), dropped: !!item.dropped }));
        for (const manual of breakoutState.manual) if (!stocks.some(stock => stock.code === manual.code)) stocks.push({ code: manual.code, name: manual.name, market: '', theme: themes[manual.code] || '', manual: true });
        return { stocks, source, message, hidden: hidden.length, alerts };
    }
    function hide(code) { // 멀티 차트에서 숨김: 전고 돌파 표의 숨김(watchlistCustom.hidden)과 같은 값을 바꾼다
        if (!/^[0-9A-Za-z]{6}$/.test(code)) throw Object.assign(new Error('종목코드가 올바르지 않습니다.'), { status: 400 });
        breakoutState.manual = breakoutState.manual.filter(item => item.code !== code);
        const settings = readSettingsFile() || {}, value = settings.watchlistCustom || {};
        const hidden = [...new Set([...(Array.isArray(value.hidden) ? value.hidden : []), code])].slice(0, 500);
        writeJsonAtomically(SETTINGS_FILE, { ...settings, watchlistCustom: { hidden, marked: (value.marked || []).filter(item => item !== code), order: (value.order || []).filter(item => item !== code) } });
        bump(); return view();
    }
    function addManual(code, name) {
        if (!/^[0-9A-Za-z]{6}$/.test(code)) throw Object.assign(new Error('종목코드가 올바르지 않습니다.'), { status: 400 });
        view();
        if (!breakoutState.manual.some(item => item.code === code)) { if (breakoutState.manual.length >= 20) throw Object.assign(new Error('직접 넣은 종목은 20개까지입니다.'), { status: 400 }); breakoutState.manual.push({ code, name: String(name || code).slice(0, 40) }); }
        // 숨겼던 종목을 직접 넣으면 숨김을 푼다
        const settings = readSettingsFile() || {}, value = settings.watchlistCustom;
        if (Array.isArray(value?.hidden) && value.hidden.includes(code)) writeJsonAtomically(SETTINGS_FILE, { ...settings, watchlistCustom: { ...value, hidden: value.hidden.filter(item => item !== code) } });
        bump(); return view();
    }
    function removeManual(code) { breakoutState.manual = breakoutState.manual.filter(item => item.code !== code); bump(); return view(); }
    function setTheme(code, theme) { // 멀티 차트 종목 카드의 테마 선택: 표 · 순위 · 수급 창이 같이 쓰는 종목 테마(stockThemes) 한 곳을 바꾼다
        if (!/^[0-9A-Za-z]{6}$/.test(code) || typeof theme !== 'string') throw Object.assign(new Error('종목코드와 테마가 필요합니다.'), { status: 400 });
        stockThemes.set({ [code]: theme }); bump(); return view();
    }
    return { view, setDate, setCandle, candle, list, ack: code => !!breakoutState.alerts?.ack(code), hide, addManual, removeManual, setTheme, custom };
})();
app.get('/api/breakout-view', (req, res) => res.set('Cache-Control', 'no-store').json({ success: true, ...breakoutChart.view(), custom: breakoutChart.custom() }));
app.put('/api/breakout-view', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ success: true, ...(req.body?.candle != null ? breakoutChart.setCandle(req.body.candle) : breakoutChart.setDate(req.body?.date)) }); }
    catch (error) { res.status(error.status || 500).json({ success: false, error: error.message }); }
});
const watchlistCodeOf = item => String(item.cod2 || item.stk_cd || item.isu_cd || item.item_cd || item.code || item.pdno || item.iscd || item.shcode || item.jong_cd || item.stck_shrn_iscd || item.arn_stk_cd || "").replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '');
// 거래대금 돌파 모드는 키를 따로 둔다(분봉 크기마다 다른 표). 평소(신고가) 키는 예전 그대로라 저장본이 그대로 읽힌다.
const watchlistSnapshotKey = (grpId, highDays, includeEtf, amount = false, candle = '3') => `${grpId}|${highDays}|${includeEtf ? 1 : 0}${amount ? `|a${candle}` : ''}`;
// 오늘보다 앞선 날짜(YYYY-MM-DD 또는 YYYYMMDD)면 YYYYMMDD, 아니면 ''(오늘이거나 잘못된 값은 평소처럼 오늘 표).
function watchlistPastDay(value) {
    const text = String(value || '').replaceAll('-', '');
    if (!/^\d{8}$/.test(text)) return '';
    return text < new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', '') ? text : '';
}
// 과거 날짜 표: 1) 그날 저장본이 있으면 그대로, 2) 없으면 저장된 일봉으로 다시 계산한다. 다시 계산하면 체결강도 · 프로그램 · 쏠림율 · 시가총액 ·
// 돌파 순서는 저장된 값이 없어 비우고, 순서는 그날 거래대금 큰 순서다. 그룹 구성은 지금 관심그룹의 종목을 쓴다(과거 구성은 알 수 없음).
async function watchlistPastResult({ rawItems, grpId, highDays, includeEtf, day, accessToken, amount = false, candle = '3' }) {
    const key = watchlistSnapshotKey(grpId, highDays, includeEtf, amount, candle);
    const dashed = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
    const cacheKey = `${day}|${key}`;
    const cached = watchlistPastCache.get(cacheKey);
    if (cached) return cached;
    const respond = (value, source) => { const result = { success: true, grp_id: grpId, high_days: highDays, date: dashed, source, ...value, server_time: new Date().toISOString() }; if (source === 'snapshot') watchlistPastCache.set(cacheKey, result); return result; };
    const saved = watchlistSnapshots.read(day, key);
    const fromSaved = () => respond({ items: stockThemes.attach(saved.payload.items || [], item => item.stk_cd), meta: { ...(saved.payload.meta || {}), live_session: false, saved_at: saved.savedAt } }, 'snapshot');
    // 거래대금 돌파는 저장본보다 분 기록 계산이 먼저다(2027-01-01): 저장본은 그 조건을 마지막으로 본 시각에 멈춰 있고 늦게 추가한 종목이 없다.
    if (saved?.payload && !amount) return fromSaved();
    if (tradingSession.openDate(dashed) === false) return respond({ items: [], meta: { closed: true, group_count: rawItems.length, matched: 0 } }, 'recalculated');
    const codes = [...new Set(rawItems.map(watchlistCodeOf).filter(Boolean))];
    const names = new Map(rawItems.map(item => [watchlistCodeOf(item), item.stk_nm || item.isu_nm || item.prdt_name || item.name || '']));
    if (amount) {
        const value = await watchlistPastAmount({ codes, names, highDays, includeEtf, day, candle, accessToken });
        if (saved?.payload && value.meta.amount.no_record) return fromSaved();
        // 다시 계산할 수 없는 칸(체결강도 · 프로그램 · 시가총액)은 저장본에 같은 종목이 있으면 그 값을 쓴다
        const kept = new Map((saved?.payload?.items || []).map(item => [item.stk_cd, item]));
        for (const item of value.items) for (const field of ['cntr_str', 'prm_netprps_amt', 'mkt_cap']) item[field] ??= kept.get(item.stk_cd)?.[field] ?? null;
        return respond(value, 'recalculated');
    }
    const history = await watchlistScreen.read(codes, accessToken);
    const matched = [];
    let checked = 0, noBar = 0;
    for (const code of codes) {
        const bars = history.bars.get(code), at = bars && watchlistScreen.atDay(bars, day);
        if (!at) { if (bars) noBar++; continue; }
        const name = names.get(code) || marketCache[code]?.name || code;
        if (rankEtf.nameExcluded(name, includeEtf)) continue;
        const etf = rankEtf.isEtf(marketCache[code]?.code);
        if (etf && !includeEtf) continue;
        const result = watchlistScreen.evaluate({ bars: at.before, live: { close: at.bar.close, high: at.bar.high, vol: at.bar.vol, open: at.bar.open }, days: highDays, liveSession: true });
        checked++;
        if (!result.pass) continue;
        const rate = at.prev?.close > 0 ? (at.bar.close - at.prev.close) / at.prev.close * 100 : null;
        matched.push({ stk_cd: code, stk_nm: name, mkt_type: ['K', 'Q'].includes(marketCache[code]?.type) ? marketCache[code].type : resolveKiwoomMarketType(marketCache[code] || {}, null), etf,
            fluc_rt: rate == null ? '0' : `${rate >= 0 ? '+' : ''}${rate.toFixed(2)}`, trde_amt: at.bar.amt || 0, cntr_str: null, mkt_cap: null, prm_netprps_amt: null,
            ma5: result.ma5, ma10: result.ma10, ma20: result.ma20, high_days: highDays, day_high: result.high, prior_high: result.prior_high });
    }
    matched.sort((a, b) => (b.trde_amt || 0) - (a.trde_amt || 0));
    matched.forEach((item, index) => { item.rank = index + 1; });
    const out = respond({ items: stockThemes.attach(matched, item => item.stk_cd), meta: { group_count: codes.length, checked, matched: matched.length, history_pending: history.pending, history_failed: history.failed, no_bar: noBar, live_session: false, recalculated: true } }, 'recalculated');
    if (history.pending === 0) watchlistPastCache.set(cacheKey, out); // 일봉이 다 받아진 계산만 재사용한다
    return out;
}
// 거래대금 돌파 표의 과거 날짜(2026-12-29): 그날 분 기록(6개월치 보관)이 있는 종목만, 그날 분봉과 그 앞 거래일의 분봉 최고 거래대금(amount-max.json)으로 다시 계산한다.
// 일봉은 통과한 종목의 등락률 · 거래대금 칸을 채울 때만 읽는다.
async function watchlistPastAmount({ codes, names, highDays, includeEtf, day, candle, accessToken }) {
    const found = [];
    let checked = 0, noToday = 0, noPrior = 0;
    for (const code of codes) {
        const name = names.get(code) || marketCache[code]?.name || code;
        if (rankEtf.nameExcluded(name, includeEtf)) continue;
        const etf = rankEtf.isEtf(marketCache[code]?.code);
        if (etf && !includeEtf) continue;
        const result = watchlistMinutes.amountBreak(code, day, { size: candle, days: highDays });
        if (result.reason === 'no-today') { noToday++; continue; }
        if (result.reason === 'no-prior') { noPrior++; continue; }
        checked++;
        if (result.pass) found.push({ code, name, etf, result });
    }
    const history = found.length ? await watchlistScreen.read(found.map(item => item.code), accessToken) : { bars: new Map(), pending: 0, failed: 0 };
    // 감지됐지만 그날 일봉이 음봉으로 끝난 종목은 장중 표처럼 맨 아래에 흐리게 남긴다(2027-01-01). 빼면 과거 목록에 오른 종목만 남아 분석이 틀어진다.
    const items = found.map(({ code, name, etf, result }) => {
        const bars = history.bars.get(code), at = bars && watchlistScreen.atDay(bars, day), rate = at?.prev?.close > 0 ? (at.bar.close - at.prev.close) / at.prev.close * 100 : null;
        return { stk_cd: code, stk_nm: name, ...(at && !watchlistScreen.isBullish(at.bar.open, at.bar.close) ? { dropped: true } : {}), mkt_type: ['K', 'Q'].includes(marketCache[code]?.type) ? marketCache[code].type : resolveKiwoomMarketType(marketCache[code] || {}, null), etf,
            fluc_rt: rate == null ? '0' : `${rate >= 0 ? '+' : ''}${rate.toFixed(2)}`, trde_amt: at?.bar.amt || 0, cntr_str: null, mkt_cap: null, prm_netprps_amt: null,
            high_days: highDays, amount_bar: { minute: result.bar.minute, size: Number(candle), amount: result.bar.amount, prior: result.prior, covered: result.covered } };
    }).sort((a, b) => (a.dropped ? 1 : 0) - (b.dropped ? 1 : 0) || a.amount_bar.minute - b.amount_bar.minute || (b.trde_amt || 0) - (a.trde_amt || 0));
    items.forEach((item, index) => { item.rank = index + 1; });
    return { items: stockThemes.attach(items, item => item.stk_cd), meta: { group_count: codes.length, checked, matched: items.filter(item => !item.dropped).length, dropped: items.filter(item => item.dropped).length, history_pending: history.pending, history_failed: history.failed,
        live_session: false, recalculated: true, amount: { candle: Number(candle), days: highDays, no_today: noToday, no_prior: noPrior, no_record: checked + noPrior === 0 && noToday > 0 } } };
}
app.get('/api/watchlist_snapshot_days', (req, res) => res.set('Cache-Control', 'no-store').json({ success: true, days: watchlistSnapshots.days() }));

/**
 * 관심종목 그룹 상세조회(ka01301) 후 정배열 · N일 신고가 종목만 돌려주는 엔드포인트(2026-12-23, watchlist-screen.js)
 * high_days: 5 · 10(기본) · 20 · 60 · 120 · 240
 */
async function watchlistRankHandler(req, res) {
    console.log("🚀 [API START] /api/watchlist_rank 요청 처리 시작");
    // 2026-12-30: 전고 돌파 판정의 서버 쪽 지연을 구간별로 남긴다(총 · 목록 준비까지 · 쏠림율 보정 · 프로그램 값 읽기). 응답이 끝날 때 한 줄.
    const timing = { t0: Date.now(), token: 0, group: 0, batch: 0, enrich: 0, history: 0, ready: 0, conc: 0, prog: 0, k100: 0, k100ms: 0, k7: 0, k7ms: 0 }; // token~history: 목록 준비 안의 구간 표시(2026-12-30, 호출 횟수는 바뀌지 않음)
    res.on('finish', () => { const end = Date.now(); fileLog(`[전고 돌파 시간] 총 ${end - timing.t0}ms · 목록 준비까지 ${timing.ready ? timing.ready - timing.t0 : '-'} (토큰 ${timing.token ? timing.token - timing.t0 : '-'} · 그룹 ${timing.group && timing.token ? timing.group - timing.token : '-'} · 일괄시세 ${timing.batch && timing.group ? timing.batch - timing.group : '-'} · 종목 보정 ${timing.enrich && timing.batch ? timing.enrich - timing.batch : '-'}[ka10100 ${timing.k100}건 ${timing.k100ms}ms · ka10007 ${timing.k7}건 ${timing.k7ms}ms] · 분기록·일봉 ${timing.history && timing.enrich ? timing.history - timing.enrich : '-'} · 판정 ${timing.ready && timing.history ? timing.ready - timing.history : '-'}) · 쏠림율 보정 ${timing.conc && timing.ready ? timing.conc - timing.ready : '-'} · 프로그램 읽기 ${timing.prog && timing.conc ? timing.prog - timing.conc : '-'} · 마무리 ${timing.prog ? end - timing.prog : '-'} (${res.statusCode})`); });

    const appKey = (process.env.KIWOOM_APPKEY || "").trim();
    const secretKey = (process.env.KIWOOM_SECRETKEY || "").trim();
    const grpId = req.query.grp_id || "074";
    const includeEtf = req.query.etf === '1';
    const highDays = watchlistScreen.parseDays(req.query.high_days);
    const amountMode = req.query.amount === '1', candleSize = breakoutState.candle || '3'; // 거래대금 돌파(2026-12-29): 분봉 크기는 멀티 차트와 같은 서버 값

    try {
        if (!appKey || !secretKey) {
            return res.status(500).json({ error: "API 키 설정 필요" });
        }

        let accessToken = await getAccessToken(appKey, secretKey);
        timing.token = Date.now();

        // 과거 날짜는 이미 받아 둔 그룹 구성이 있으면 키움 관심종목 조회(ka01301)를 다시 하지 않는다(표를 다시 읽을 때마다 호출이 늘지 않게, 2026-12-27).
        const earlyPast = watchlistPastDay(req.query.date);
        if (earlyPast && breakoutState.members.has(grpId)) {
            if (breakoutParamsChanged({ grp: grpId, days: highDays, etf: includeEtf, amount: amountMode })) breakoutState.rev++;
            return res.json(await watchlistPastResult({ rawItems: breakoutState.members.get(grpId), grpId, highDays, includeEtf, day: earlyPast, accessToken, amount: amountMode, candle: candleSize }));
        }

        console.log(`Step 2: 관심종목 그룹 상세조회 (arn_grp_id=${grpId})...`);
        const response = await axios.post(
            "https://api.kiwoom.com/api/dostk/watchlist",
            {
                "arn_grp_id": grpId
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${accessToken}`,
                    "api-id": "ka01301",
                    "cont-yn": "n",
                    "next-key": "n"
                },
                timeout: 5000
            }
        );

        console.log("DEBUG: ka01301 Full Response Data:", JSON.stringify(response.data, null, 2));

        if (response.data.return_code === 3 || (response.data.return_msg && response.data.return_msg.includes("Token이 유효하지 않습니다"))) {
            console.warn("⚠️ 토큰 만료/유효하지 않음 감지. 캐시를 초기화합니다.");
            rejectMainKiwoomToken();
        }

        if (response.data.return_code !== 0 && response.data.return_code !== undefined) {
            console.error(`❌ ka01301 에러 [${response.data.return_code}]: ${response.data.return_msg}`);
            return res.status(400).json({
                success: false,
                error: response.data.return_msg || `키움 관심종목조회 실패 (${response.data.return_code})`,
                return_code: response.data.return_code
            });
        }

        let rawItems = [];
        if (Array.isArray(response.data)) {
            rawItems = response.data;
        } else if (Array.isArray(response.data.nofj)) {
            rawItems = response.data.nofj;
        } else if (Array.isArray(response.data.item_list)) {
            rawItems = response.data.item_list;
        } else if (Array.isArray(response.data.item)) {
            rawItems = response.data.item;
        } else if (Array.isArray(response.data.items)) {
            rawItems = response.data.items;
        } else if (Array.isArray(response.data.data)) {
            rawItems = response.data.data;
        } else if (Array.isArray(response.data.output)) {
            rawItems = response.data.output;
        } else if (Array.isArray(response.data.output1)) {
            rawItems = response.data.output1;
        } else if (Array.isArray(response.data.output2)) {
            rawItems = response.data.output2;
        } else if (Array.isArray(response.data.watchlist)) {
            rawItems = response.data.watchlist;
        } else if (Array.isArray(response.data.grp_list)) {
            rawItems = response.data.grp_list;
        } else {
            for (const key of Object.keys(response.data)) {
                if (Array.isArray(response.data[key])) {
                    rawItems = response.data[key];
                    break;
                }
            }
        }

        // 과거 날짜(2026-12-27): 오늘이 아닌 날을 고르면 그날의 표를 저장본 또는 저장된 일봉 계산으로 돌려준다(시세 조회 없음).
        breakoutState.members.set(grpId, rawItems); // 멀티 차트 창이 같은 그룹 · 기간 · 종목을 보게(2026-12-27)
        const paramsChanged = breakoutParamsChanged({ grp: grpId, days: highDays, etf: includeEtf, amount: amountMode });
        const pastDay = watchlistPastDay(req.query.date);
        if (paramsChanged && pastDay) breakoutState.rev++;
        else if (paramsChanged) breakoutState.paramsPending = true;
        if (pastDay) return res.json(await watchlistPastResult({ rawItems, grpId, highDays, includeEtf, day: pastDay, accessToken, amount: amountMode, candle: candleSize }));

        fileLog(`Step 3: 관심종목 종목별 데이터 보정 시작 (${rawItems.length}개)...`);
        
        // 1. 모든 종목 코드 추출
        const stockCodes = rawItems.map(item => (item.cod2 || item.stk_cd || item.isu_cd || item.item_cd || item.code || item.pdno || item.iscd || "").replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '')).filter(Boolean);

        // 2. ka10095 (관심종목정보요청)를 통한 일괄 시세/거래대금/종목명 조회 (한 번의 요청으로 최대 100개 종목 조회 가능)
        timing.group = Date.now();
        const batchMap = {};
        // ka10095는 한 번에 100종목까지라 100개씩 나눠 부른다(그룹은 보통 100종목 이하라 대개 한 번).
        // 멀티 차트에 직접 넣은 종목도 같은 응답으로 받는다(합쳐서 100종목 이하일 때만, 넘으면 표의 종목만).
        const manualCodes = breakoutState.manual.map(item => item.code).filter(code => code && !stockCodes.includes(code));
        const batchCodes = stockCodes.length + manualCodes.length <= 100 ? [...stockCodes, ...manualCodes] : stockCodes;
        for (let from = 0; from < batchCodes.length; from += 100) {
            try {
                const part = batchCodes.slice(from, from + 100);
                const batchCdString = part.map(c => `${c}_AL`).join('|');
                fileLog(`Step 3-A: ka10095 관심종목 일괄 조회 시도 (${part.length}개 종목)...`);
                const batchResponse = await axios.post(
                    "https://api.kiwoom.com/api/dostk/stkinfo",
                    { "stk_cd": batchCdString },
                    {
                        headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${accessToken}`,
                            "api-id": "ka10095",
                        },
                        timeout: 7000
                    }
                );

                const batchList = batchResponse.data?.atn_stk_infr || batchResponse.data?.data || batchResponse.data?.output || [];
                fileLog(`Step 3-A: ka10095 응답 수신 완료 (${batchList.length}개 종목 데이터 수신)`);

                for (const bItem of batchList) {
                    const bCode = (bItem.stk_cd || "").replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '');
                    if (bCode) {
                        const price = value => Math.abs(Number(String(value ?? '').replace(/[,+\s]/g, ''))) || 0;
                        batchMap[bCode] = {
                            stk_nm: bItem.stk_nm || '',
                            fluc_rt: bItem.flu_rt || bItem.fluc_rt || bItem.base_comp_chgr || '0',
                            trde_amt: parseInt(bItem.trde_prica || bItem.trde_amt || 0) || 0,
                            // 같은 응답에서 표의 나머지 칸과 오늘 봉(현재가 · 고가 · 거래량)을 만든다. 추가 호출 없음.
                            cntr_str: bItem.cntr_str ?? null,
                            mkt_cap: bItem.mac ?? null,
                            cur: price(bItem.cur_prc),
                            high: price(bItem.high_pric),
                            open: price(bItem.open_pric), // 일봉 양봉 판정(2026-12-30)
                            vol: bItem.trde_qty == null ? null : price(bItem.trde_qty),
                            // 멀티 차트 분 기록용(같은 응답)
                            low: price(bItem.low_pric), dt: String(bItem.dt || ''),
                            amount: bItem.trde_prica == null ? null : price(bItem.trde_prica),
                            power: bItem.cntr_str == null || bItem.cntr_str === '' ? null : Number(String(bItem.cntr_str).replace(/[+,\s]/g, ''))
                        };
                        // 이름 캐싱
                        if (bItem.stk_nm && (!marketCache[bCode] || !marketCache[bCode].name)) {
                            marketCache[bCode] = { ...(marketCache[bCode] || {}), name: bItem.stk_nm };
                        }
                    }
                }
            } catch (batchErr) {
                fileLog(`[Warning] ka10095 일괄 조회 실패, 개별 조회로 전환: ${batchErr.message}`);
            }
        }

        timing.batch = Date.now();
        const enrichedItems = [];
        const chunkSize = 1;

        for (let i = 0; i < rawItems.length; i += chunkSize) {
            const chunk = rawItems.slice(i, i + chunkSize);
            let called = false;
            const chunkPromises = chunk.map(async (item) => {
                const stockCode = (item.cod2 || item.stk_cd || item.isu_cd || item.item_cd || item.code || item.pdno || item.iscd || item.shcode || item.jong_cd || item.stck_shrn_iscd || item.arn_stk_cd || "").replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '');
                if (!stockCode) return null;

                let stockName = item.stk_nm || item.isu_nm || item.prdt_name || item.name || '';
                let marketType = null;
                let trdeAmtMillion = parseInt(item.trde_amt || item.trde_prica || item.acml_tr_pbmn || 0) || 0;
                let flucRt = item.fluc_rt || item.flu_rt || item.prdy_ctrt || item.base_comp_chgr || item.chg_rt || '0';

                // ka10095 일괄 데이터 우선 적용
                if (batchMap[stockCode]) {
                    const b = batchMap[stockCode];
                    if (b.stk_nm) stockName = b.stk_nm;
                    if (b.fluc_rt) flucRt = b.fluc_rt;
                    if (b.trde_amt !== undefined) trdeAmtMillion = b.trde_amt;
                }

                try {
                    // 1. 시장구분 및 종목명 (ka10100) - 캐시 우선 확인
                    const cachedMarket = marketCache[stockCode];
                    if (cachedMarket && cachedMarket.code != null && String(cachedMarket.code) !== '') {
                        const cached = cachedMarket;
                        if (cached.name && !stockName) stockName = cached.name;
                        marketType = ['K', 'Q'].includes(cached.type) ? cached.type : resolveKiwoomMarketType(cached, marketType);
                    } else if (isStockCode(stockCode)) {
                        // 2026-12-30: 'BLANK' 같은 자리 표시는 묻지도 않으면서 호출한 것으로 쳐 종목마다 50ms씩 쉬었다(오라클 로그: 종목 보정 약 0.5초 = BLANK 10개 × 50ms, ka10100 · ka10007 0건).
                        called = true;
                        try {
                            const k100Start = Date.now(); timing.k100++;
                            const basicInfoResponse = await axios.post(
                                "https://api.kiwoom.com/api/dostk/stkinfo",
                                { "stk_cd": stockCode },
                                {
                                    headers: {
                                        "Content-Type": "application/json",
                                        "Authorization": `Bearer ${accessToken}`,
                                        "api-id": "ka10100",
                                    },
                                    timeout: 3000
                                }
                            );
                            timing.k100ms += Date.now() - k100Start;
                            const basicInfo = basicInfoResponse.data;
                            const mktCode = String(basicInfo.marketCode || basicInfo.mkt_cd || "");
                            const fetchedName = basicInfo.stk_nm || basicInfo.name || basicInfo.isu_nm || basicInfo.item_nm || "";

                            if (fetchedName && !stockName) stockName = fetchedName;

                            marketType = resolveKiwoomMarketType(basicInfo, marketType);

                            marketCache[stockCode] = { name: stockName, type: marketType, code: mktCode };
                        } catch (e) {
                            fileLog(`[Warning] ka10100 failed for (${stockCode}): ${e.message}`);
                        }
                    }

                    // 0. ETF 필터링: 'ETF 포함'을 끄면 이름(KODEX · TIGER)과 시장 코드(8)로 뺀다
                    if (rankEtf.nameExcluded(stockName, includeEtf)) return null;
                    const etf = rankEtf.isEtf(marketCache[stockCode]?.code);
                    if (etf) { if (!includeEtf) return null; marketType = 'K'; }

                    // 2. 만약 batchMap에 없었던 경우만 개별 ka10007 호출 (시세표성정보요청)
                    // 2026-12-30: 'BLANK' 같은 자리 표시는 키움이 값을 주지 않는데도 갱신마다 물어 ka10007 한도(429)만 채웠다 → 종목코드 모양일 때만 묻는다.
                    if (isStockCode(stockCode) && (!batchMap[stockCode] || (!trdeAmtMillion && flucRt === '0'))) {
                        called = true;
                        const k7Start = Date.now(); timing.k7++;
                        try {
                            const detailResponse = await axios.post(
                                "https://api.kiwoom.com/api/dostk/mrkcond",
                                { "stk_cd": `${stockCode}_AL` },
                                {
                                    headers: {
                                        "Content-Type": "application/json",
                                        "Authorization": `Bearer ${accessToken}`,
                                        "api-id": "ka10007",
                                    },
                                    timeout: 3000
                                }
                            );
                            timing.k7ms += Date.now() - k7Start;
                            const detail = detailResponse.data;
                            if (detail.trde_prica) {
                                trdeAmtMillion = parseInt(detail.trde_prica) || 0;
                            }
                            if (detail.flu_rt || detail.fluc_rt || detail.base_comp_chgr || detail.prdy_ctrt) {
                                flucRt = detail.flu_rt || detail.fluc_rt || detail.base_comp_chgr || detail.prdy_ctrt;
                            }
                            if (!stockName && (detail.stk_nm || detail.isu_nm || detail.name)) {
                                stockName = detail.stk_nm || detail.isu_nm || detail.name;
                            }
                        } catch (e) {
                            fileLog(`[Warning] ka10007 individual fallback failed for (${stockCode}): ${e.message}`);
                        }
                    }

                    return {
                        ...item,
                        stk_cd: stockCode,
                        stk_nm: stockName || stockCode,
                        mkt_type: marketType,
                        etf,
                        fluc_rt: flucRt,
                        trde_amt: trdeAmtMillion
                    };
                } catch (err) {
                    fileLog(`[Warning] Enrichment catch for ${stockCode}: ${err.message}`);
                    return {
                        ...item,
                        stk_cd: stockCode,
                        stk_nm: stockName || stockCode,
                        mkt_type: marketType,
                        fluc_rt: flucRt,
                        trde_amt: trdeAmtMillion
                    };
                }
            });

            const processed = await Promise.all(chunkPromises);
            enrichedItems.push(...processed.filter(p => p !== null));

            // ka10100 / ka10007 호출이 발생한 경우 레이트 리밋 방지 대기
            if (called) await new Promise(resolve => setTimeout(resolve, 50));
        }

        fileLog(`Step 4: 관심종목 최종 보정 완료 (총 ${enrichedItems.length}개 반환)`);
        timing.enrich = Date.now();

        // 조건 판정(2026-12-23): ETF 걸러내기가 끝난 종목만 저장된 일봉 + 오늘 봉(ka10095)으로 본다. 비싼 호출(프로그램 · 쏠림율)은 통과한 종목에만 한다.
        // 오늘 봉은 거래일이고 현물 장이 열린 뒤(08:00~)에만 붙인다. 휴장일 · 장 시작 전에는 ka10095가 직전 거래일 값을 주고 저장된 일봉에도 그날이 있어 두 번 세게 된다.
        const kstNow = new Date(Date.now() + 9 * 3600000);
        const openToday = tradingSession.openDate(kstNow.toISOString().slice(0, 10)); // true · false · null(달력 모름)
        const liveSession = openToday === true ? kstNow.getUTCHours() * 60 + kstNow.getUTCMinutes() >= 480 : openToday === false ? false : null;
        // 멀티 차트용 분 기록(2026-12-28): 거래일 장 중(08:00~20:00)에 오늘 값이 온 종목만, 숨긴 종목은 빼고 남긴다. 새 호출은 없다.
        if (liveSession === true) {
            try {
                const hiddenCodes = new Set(Array.isArray(readSettingsFile()?.watchlistCustom?.hidden) ? readSettingsFile().watchlistCustom.hidden : []);
                const todayCompact = kstNow.toISOString().slice(0, 10).replaceAll('-', '');
                const minuteNow = kstNow.getUTCHours() * 60 + kstNow.getUTCMinutes();
                const ticks = Object.entries(batchMap).filter(([code, row]) => !hiddenCodes.has(code) && row.cur > 0 && tradeState({ dt: row.dt, today: todayCompact }) !== 'stale')
                    .map(([code, row]) => ({ code, price: row.cur, high: row.high || null, low: row.low || null, qty: row.vol, amount: row.amount, strength: Number.isFinite(row.power) ? row.power : null }));
                watchlistMinutes.recordTicks(todayCompact, minuteNow, ticks);
            } catch (error) { fileLog(`[Warning] 멀티 차트 분 기록 실패: ${error.message}`); }
        }
        const todayCompact = kstNow.toISOString().slice(0, 10).replaceAll('-', '');
        watchlistMinutes.touchMembers(todayCompact, enrichedItems.map(item => item.stk_cd)); // 밤 수집(amount-max-collect.js)이 채울 종목: 표에 보인 종목
        // 거래대금 돌파(2026-12-29): 일봉 · 이평은 쓰지 않는다(정배열도 보지 않는다). 오늘(장이 열린 뒤) 또는 직전 거래일의 size분봉 하나가 앞선 거래일들의
        // 분봉 하나 최고 거래대금보다 크고 양봉이면 통과. 새 증권사 호출 없음(이미 받은 ka10095를 분 단위로 남긴 자료와 거래일마다 뽑아 둔 최고값만 읽는다).
        const amountDay = amountMode ? (liveSession === false ? watchlistMinutes.priorOpenDays(todayCompact, 1)[0] : todayCompact) : '';
        const history = amountMode ? { bars: new Map(), pending: 0, network: 0, stored: 0, failed: 0 } : await watchlistScreen.read(enrichedItems.map(item => item.stk_cd), accessToken);
        timing.history = Date.now();
        const matched = [];
        let checked = 0, noLive = 0, shortHistory = 0, noPrior = 0, noToday = 0, coveredMost = 0;
        for (const item of amountMode ? enrichedItems : []) {
            const batch = batchMap[item.stk_cd];
            if (liveSession === true) {
                const trade = batch ? tradeState({ volume: batch.vol, dt: batch.dt, today: todayCompact }) : 'unknown';
                if (!batch || !(batch.cur > 0) || trade === 'stale' || trade === 'untraded') { noLive++; continue; }
            }
            const found = watchlistMinutes.amountBreak(item.stk_cd, amountDay, { size: candleSize, days: highDays });
            if (found.reason === 'no-today') { noToday++; continue; }
            if (found.reason === 'no-prior') { noPrior++; continue; }
            checked++; coveredMost = Math.max(coveredMost, found.covered);
            if (!found.pass) continue;
            if (liveSession !== false && batch && !watchlistScreen.isBullish(batch.open, batch.cur)) continue; // 일봉 양봉이어야 한다(2026-12-30)
            const at = Date.parse(`${amountDay.slice(0, 4)}-${amountDay.slice(4, 6)}-${amountDay.slice(6)}T00:00:00+09:00`) + found.bar.minute * 60000;
            matched.push({ ...item, cntr_str: batch?.cntr_str ?? null, mkt_cap: batch?.mkt_cap ?? null, high_days: highDays, breakout_at: new Date(at).toISOString(),
                amount_bar: { minute: found.bar.minute, size: Number(candleSize), amount: found.bar.amount, prior: found.prior, covered: found.covered } });
        }
        for (const item of amountMode ? [] : enrichedItems) {
            const bars = history.bars.get(item.stk_cd);
            if (!bars) continue;
            const batch = batchMap[item.stk_cd];
            const result = watchlistScreen.evaluate({ bars, live: batch ? { close: batch.cur, high: batch.high, vol: batch.vol, dt: batch.dt, open: batch.open } : null, days: highDays, liveSession, today: kstNow.toISOString().slice(0, 10).replaceAll('-', '') });
            if (result.reason === 'no-live') { noLive++; continue; }
            if (result.reason === 'short') shortHistory++;
            checked++;
            if (!result.pass) continue;
            matched.push({ ...item, cntr_str: batch?.cntr_str ?? null, mkt_cap: batch?.mkt_cap ?? null, ma5: result.ma5, ma10: result.ma10, ma20: result.ma20, high_days: highDays, day_high: result.high, prior_high: result.prior_high });
        }
        // 순위: 전고돌파를 처음 본 시각 순서(먼저 돌파한 종목이 위). 장중에만 시각을 기록하고, 시각이 없는 종목(휴장일 · 서버 재시작 뒤 첫 조회 등)은 뒤에서 거래대금 큰 순서.
        const seenDay = kstNow.toISOString().slice(0, 10);
        const snapshotKey = watchlistSnapshotKey(grpId, highDays, includeEtf, amountMode, candleSize);
        const caughtDay = seenDay.replaceAll('-', '');
        const caughtBefore = watchlistCaught.read(caughtDay, snapshotKey); // 서버를 다시 켜기 전에 잡힌 종목(처음 잡힌 시각 포함)
        for (const key of watchlistBreakoutSeen.keys()) if (!key.startsWith(seenDay)) watchlistBreakoutSeen.delete(key);
        for (const item of amountMode ? [] : matched) { // 거래대금 돌파는 돌파한 분봉의 시각이 이미 들어 있다
            const key = `${seenDay}|${highDays}|${item.stk_cd}`;
            if (!watchlistBreakoutSeen.has(key) && caughtBefore[item.stk_cd]?.at) watchlistBreakoutSeen.set(key, caughtBefore[item.stk_cd].at); // 재시작 뒤에도 먼저 돌파한 순서를 지킨다
            if (liveSession === true && !watchlistBreakoutSeen.has(key)) watchlistBreakoutSeen.set(key, Date.now());
            const at = watchlistBreakoutSeen.get(key);
            if (at) item.breakout_at = new Date(at).toISOString();
        }
        // 오늘 잡혔다가 지금은 조건에서 빠진 종목(정배열이 깨진 경우 등)도 표 맨 아래에 흐리게 남긴다. 일봉이 아직 다 안 받아진 조회는 판정이 덜 끝났으니 붙이지 않는다.
        const passingCodes = new Set(matched.map(item => item.stk_cd));
        if (liveSession === true && matched.length) watchlistCaught.record(caughtDay, snapshotKey, matched.map(item => ({ code: item.stk_cd, at: Date.parse(item.breakout_at || ''), item })));
        if (history.pending === 0) {
            const present = new Map(enrichedItems.map(item => [item.stk_cd, item]));
            for (const [code, entry] of Object.entries(watchlistCaught.read(caughtDay, snapshotKey))) {
                if (passingCodes.has(code) || !present.has(code)) continue; // 지금 그룹에 없거나 숨긴 종목은 붙이지 않는다
                matched.push({ ...entry.item, ...present.get(code), dropped: true, breakout_at: new Date(entry.at).toISOString() });
            }
        }
        matched.sort((a, b) => (a.dropped ? 1 : 0) - (b.dropped ? 1 : 0) || (a.breakout_at ? 0 : 1) - (b.breakout_at ? 0 : 1) || (a.breakout_at || '').localeCompare(b.breakout_at || '') || (b.trde_amt || 0) - (a.trde_amt || 0));
        matched.forEach((item, index) => { item.rank = index + 1; });

        // 거래대금 상위 표와 같은 칸(쏠림율 자리는 돌파 배수라 ka20001은 부르지 않는다, 2026-12-31): 프로그램 순매수(ka90008, 30초 재사용) · 테마
        timing.ready = Date.now();
        timing.conc = Date.now();
        const programs = await programNetBuy.read(matched.map(item => item.stk_cd), accessToken, '_AL', 0, 0); timing.prog = Date.now(); // 전고 돌파 표는 프로그램 값을 기다리지 않고(2026-12-29) LS 대기열에서도 먼저 처리한다
        const resultItems = stockThemes.attach(matched.map(item => ({ ...item, prm_netprps_amt: programs.get(item.stk_cd) ?? null })), item => item.stk_cd);
        fileLog(amountMode
            ? `[관심종목] 그룹 ${grpId}: ${enrichedItems.length}종목 중 판정 ${checked} · 통과 ${resultItems.length} (${highDays}일 거래대금 돌파 · ${candleSize}분봉 · ${amountDay} · 기록 없음 ${noToday} · 비교 자료 없음 ${noPrior})`
            : `[관심종목] 그룹 ${grpId}: ${enrichedItems.length}종목 중 판정 ${checked} · 통과 ${resultItems.length} (${highDays}일 신고가 · 일봉 키움 ${history.network} · 저장 ${history.stored} · 대기 ${history.pending})`);

        const payload = {
            success: true,
            grp_id: grpId,
            high_days: highDays,
            items: resultItems,
            meta: { group_count: enrichedItems.length, checked, matched: resultItems.filter(item => !item.dropped).length, dropped: resultItems.filter(item => item.dropped).length, history_pending: history.pending, history_failed: history.failed,
                history_network: history.network, history_stored: history.stored, no_live: noLive, short_history: shortHistory, live_session: liveSession,
                ...(amountMode ? { amount: { candle: Number(candleSize), days: highDays, day: amountDay, no_today: noToday, no_prior: noPrior, covered_days: coveredMost } } : {}) },
            server_time: new Date().toISOString()
        };
        // 거래일 장이 열린 뒤의 표는 그날의 저장본으로 남긴다(그날 마지막 조회가 남는다). 일봉이 다 안 받아진 조회는 저장하지 않는다.
        if (liveSession !== false || resultItems.length) breakoutState.live.set(snapshotKey, { at: Date.now(), items: resultItems });
        if (breakoutState.paramsPending) { breakoutState.paramsPending = false; breakoutState.rev++; } // 표 설정이 바뀐 새 목록이 준비됐으니 멀티 차트가 다시 읽게 한다
        if (liveSession === true && history.pending === 0) watchlistSnapshots.save(seenDay.replaceAll('-', ''), snapshotKey, payload);
        // 새로 잡힌 종목: 장중에 계산한 표만 판정한다(저장본 · 장 마감 뒤 조회는 켜진 것만 그대로 보여 준다). payload는 저장본에도 들어가므로 복사해서 붙인다.
        const alertDay = String(seenDay).replaceAll('-', '');
        const alerts = liveSession === true ? breakoutState.alerts?.update(snapshotKey, alertDay, resultItems.filter(item => !item.dropped).map(item => item.stk_cd)) : breakoutState.alerts?.codes(snapshotKey, alertDay);
        res.json({ ...payload, alerts: alerts || [] });

    } catch (error) {
        fileLog(`❌ ka01301 에러: ${error.message}`);
        console.error("❌ ka01301 에러:", error.message);
        res.status(500).json({
            success: false,
            error: error.message,
            details: error.response?.data || null
        });
    }
}
app.get('/api/watchlist_rank', watchlistRankHandler);
// 새로 잡힌 종목을 눌러 확인(2026-12-29): 서버에 기억해 멀티 차트도 같이 멈추게 한다
app.post('/api/watchlist_alert_ack', (req, res) => {
    const code = String(req.body?.code || '');
    if (!/^[0-9A-Za-z]{6}$/.test(code)) return res.status(400).json({ success: false, error: '종목코드가 올바르지 않습니다.' });
    res.json({ success: true, cleared: !!breakoutState.alerts.ack(code) });
});
// 거래대금 돌파용 앞선 날 최고값을 지금 한 번에 채운다(2026-12-29 배포한 날 한 번 · 이 서버 자신에서만). 평소에는 밤 수집이 알아서 채운다.
let amountMaxCollectorRef = null;
app.post('/api/watchlist_amount_max_backfill', (req, res) => {
    if (!isServerLocalRequest(req)) return res.status(403).json({ success: false, error: '이 서버 안에서만 쓸 수 있습니다' });
    if (!amountMaxCollectorRef) return res.status(503).json({ success: false, error: '수집기가 아직 시작되지 않았습니다' });
    amountMaxCollectorRef.tick({ force: true }).then(count => fileLog(`[거래대금 최고값 수집] 지금 한 번 채우기 끝: ${JSON.stringify(count)}`)).catch(error => fileLog('[거래대금 최고값 수집] 지금 한 번 채우기 실패: ' + error.message));
    res.json({ success: true, started: true, members: watchlistMinutes.members().length });
});

/**
 * 관심종목 전체 디버깅용 엔드포인트
 * 브라우저나 curl로 http://localhost:3001/api/watchlist_debug?grp_id=074 호출 시
 * 키움 API와의 원본 요청/응답 전체를 JSON으로 확인 가능
 */
app.get('/api/watchlist_debug', async (req, res) => {
    const appKey = (process.env.KIWOOM_APPKEY || "").trim();
    const secretKey = (process.env.KIWOOM_SECRETKEY || "").trim();
    const grpId = req.query.grp_id || "074";

    const debugLogs = [];
    const log = (msg) => {
        debugLogs.push(`[${new Date().toLocaleTimeString()}] ${msg}`);
        console.log(`[WatchlistDebug] ${msg}`);
    };

    try {
        log(`1. 토큰 발급 시작 (AppKey: ${appKey.substring(0, 8)}...)`);
        const tokenRes = await axios.post(
            "https://api.kiwoom.com/oauth2/token",
            {
                grant_type: "client_credentials",
                appkey: appKey,
                secretkey: secretKey
            },
            {
                headers: { "Content-Type": "application/json" },
                timeout: 10000
            }
        );

        log(`Token 응답 return_code: ${tokenRes.data.return_code}, return_msg: ${tokenRes.data.return_msg || 'OK'}`);
        const token = tokenRes.data.token || tokenRes.data.access_token;

        if (!token) {
            return res.json({
                success: false,
                step: "token",
                tokenResponse: tokenRes.data,
                logs: debugLogs
            });
        }

        log("2. ka01300 (그룹 리스트) 호출...");
        let groupResData = null;
        try {
            const grpRes = await axios.post(
                "https://api.kiwoom.com/api/dostk/watchlist",
                {},
                {
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${token}`,
                        "api-id": "ka01300",
                        "cont-yn": "n",
                        "next-key": "n"
                    },
                    timeout: 10000
                }
            );
            groupResData = grpRes.data;
            log(`ka01300 응답 수신 완료 (Status: ${grpRes.status})`);
        } catch (e) {
            groupResData = { error: e.message, response: e.response?.data };
            log(`ka01300 실패: ${e.message}`);
        }

        log(`3. ka01301 (그룹 ${grpId} 상세조회) 호출...`);
        let detailResData = null;
        try {
            const dRes = await axios.post(
                "https://api.kiwoom.com/api/dostk/watchlist",
                { "arn_grp_id": String(grpId) },
                {
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${token}`,
                        "api-id": "ka01301",
                        "cont-yn": "n",
                        "next-key": "n"
                    },
                    timeout: 10000
                }
            );
            detailResData = dRes.data;
            log(`ka01301 응답 수신 완료 (Status: ${dRes.status})`);
        } catch (e) {
            detailResData = { error: e.message, response: e.response?.data };
            log(`ka01301 실패: ${e.message}`);
        }

        res.json({
            success: true,
            tested_grp_id: grpId,
            token_sample: token ? `${token.substring(0, 15)}...` : null,
            ka01300_groups_raw: groupResData,
            ka01301_detail_raw: detailResData,
            logs: debugLogs
        });
    } catch (e) {
        log(`전체 디버그 실패: ${e.message}`);
        res.status(500).json({
            success: false,
            error: e.message,
            response: e.response?.data,
            logs: debugLogs
        });
    }
});

/**
 * 토스증권 캘린더 프록시 엔드포인트 (X-Frame-Options 우회 및 임베드용)
 */
app.get(['/api/toss_calendar', '/calendar'], async (req, res) => {
    if (req.path === '/api/toss_calendar') {
        const session = getSessionFromRequest(req);
        if (!session) return res.status(401).json({ success: false, error: '로그인이 필요합니다.' });
    }
    try {
        const response = await axios.get('https://www.tossinvest.com/calendar', {
            headers: {
                // Toss checks the requesting browser version; forward the actual
                // browser UA instead of presenting the server as stale Chrome 120.
                'User-Agent': req.get('user-agent') || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
                'Accept': req.get('accept') || 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                'Accept-Language': req.get('accept-language') || 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7'
            },
            timeout: 10000
        });
        let html = response.data;
        if (typeof html === 'string') {
            const calendarProxyBootstrap = `<base href="https://www.tossinvest.com/"><script>
                (() => {
                    const proxyPath = '/api/toss_calendar_proxy';
                    const proxyPrefix = window.location.origin + proxyPath + '?url=';
                    const originalFetch = window.fetch.bind(window);
                    const traceMonthlyRequest = (transport, originalUrl, rewrittenUrl) => {
                        try {
                            if (/calendar\\/monthly/i.test(String(originalUrl)) || /calendar\\/monthly/i.test(String(rewrittenUrl))) {
                                console.info('[TossCalendarTrace] monthly request', { transport, originalUrl: String(originalUrl), rewrittenUrl: String(rewrittenUrl) });
                            }
                        } catch (_) {}
                    };
                    const rewriteUrl = (value) => {
                        let url;
                        try { url = new URL(value, window.location.href); } catch (_) { return value; }
                        // The Toss <base> can resolve our relative proxy URL to Toss itself.
                        // Always pin existing proxy requests back to the dashboard origin.
                        if (url.pathname.startsWith(proxyPath)) {
                            return window.location.origin + url.pathname + url.search + url.hash;
                        }
                        if (url.origin === window.location.origin && !url.pathname.startsWith('/api/toss_calendar_proxy')) {
                            url = new URL(url.pathname + url.search + url.hash, 'https://www.tossinvest.com');
                        }
                        if (url.protocol === 'https:' && (/(^|\\.)tossinvest\\.com$/i.test(url.hostname) || /(^|\\.)toss\\.im$/i.test(url.hostname))) {
                            return proxyPrefix + encodeURIComponent(url.href);
                        }
                        return value;
                    };
                    const rewriteCalendarChunkUrl = (value) => {
                        try {
                            const url = new URL(value, document.baseURI);
                            const isTossHost = /(^|\\.)tossinvest\\.com$/i.test(url.hostname) || /(^|\\.)toss\\.im$/i.test(url.hostname);
                            if (isTossHost && /^\\/assets\\/v\\d+\\/_next\\/static\\/chunks\\/.+\\.js$/i.test(url.pathname)) {
                                return window.location.origin + url.pathname + url.search + url.hash;
                            }
                        } catch (_) {}
                        return value;
                    };
                    const scriptSrcDescriptor = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
                    if (scriptSrcDescriptor && scriptSrcDescriptor.configurable && typeof scriptSrcDescriptor.set === 'function') {
                        Object.defineProperty(HTMLScriptElement.prototype, 'src', {
                            ...scriptSrcDescriptor,
                            set(value) { scriptSrcDescriptor.set.call(this, rewriteCalendarChunkUrl(value)); }
                        });
                    }
                    const linkHrefDescriptor = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, 'href');
                    if (linkHrefDescriptor && linkHrefDescriptor.configurable && typeof linkHrefDescriptor.set === 'function') {
                        Object.defineProperty(HTMLLinkElement.prototype, 'href', {
                            ...linkHrefDescriptor,
                            set(value) { linkHrefDescriptor.set.call(this, rewriteCalendarChunkUrl(value)); }
                        });
                    }
                    window.fetch = (input, init) => {
                        if (input instanceof Request) {
                            const rewritten = rewriteUrl(input.url);
                            traceMonthlyRequest('fetch', input.url, rewritten);
                            return rewritten === input.url
                                ? originalFetch(input, init)
                                : originalFetch(new Request(rewritten, new Request(input, init)));
                        }
                        const rewritten = rewriteUrl(input);
                        traceMonthlyRequest('fetch', input, rewritten);
                        return originalFetch(rewritten, init);
                    };
                    if (window.SharedWorker) {
                        const NativeSharedWorker = window.SharedWorker;
                        window.SharedWorker = new Proxy(NativeSharedWorker, {
                            construct(target, args) {
                                const workerUrl = rewriteUrl(args[0]);
                                return Reflect.construct(target, [workerUrl, ...args.slice(1)]);
                            }
                        });
                    }
                    const wrapHistoryMethod = (method) => {
                        const original = method.bind(history);
                        return (state, unused, value) => {
                            if (value != null) {
                                try {
                                    const parsed = new URL(String(value), document.baseURI);
                                    // An absolute path is still resolved against the Toss <base>.
                                    // Pin History API updates to this iframe's actual origin.
                                    value = window.location.origin + parsed.pathname + parsed.search + parsed.hash;
                                } catch (_) {}
                            }
                            return original(state, unused, value);
                        };
                    };
                    history.pushState = wrapHistoryMethod(history.pushState);
                    history.replaceState = wrapHistoryMethod(history.replaceState);
                    const originalOpen = XMLHttpRequest.prototype.open;
                    XMLHttpRequest.prototype.open = function(method, url, ...args) {
                        const rewritten = rewriteUrl(url);
                        traceMonthlyRequest('xhr', url, rewritten);
                        return originalOpen.call(this, method, rewritten, ...args);
                    };
                    // Image hosts use same-site response headers, so browsers
                    // block their direct responses inside this cross-origin embed.
                    // Relay image URLs through the dashboard origin as well.
                    const rewriteImageUrl = value => {
                        if (value == null || String(value).trim() === '') return value;
                        const rewritten = rewriteUrl(value);
                        return typeof rewritten === 'string' ? rewritten : value;
                    };
                    for (const property of ['src', 'srcset']) {
                        const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, property);
                        if (!descriptor || typeof descriptor.set !== 'function' || !descriptor.configurable) continue;
                        Object.defineProperty(HTMLImageElement.prototype, property, {
                            ...descriptor,
                            set(value) {
                                if (property === 'src') {
                                    descriptor.set.call(this, rewriteImageUrl(value));
                                    return;
                                }
                                const rewritten = String(value).split(',').map(candidate => {
                                    const [url, ...size] = candidate.trim().split(/\\s+/);
                                    return [rewriteImageUrl(url), ...size].join(' ');
                                }).join(', ');
                                descriptor.set.call(this, rewritten);
                            }
                        });
                    }
                    const originalSetAttribute = Element.prototype.setAttribute;
                    Element.prototype.setAttribute = function(name, value) {
                        const attributeName = String(name).toLowerCase();
                        if (this instanceof HTMLScriptElement && attributeName === 'src') {
                            value = rewriteCalendarChunkUrl(value);
                        } else if (this instanceof HTMLLinkElement && attributeName === 'href') {
                            value = rewriteCalendarChunkUrl(value);
                        } else if (this instanceof HTMLImageElement && attributeName === 'src') {
                            value = rewriteImageUrl(value);
                        } else if (this instanceof HTMLImageElement && attributeName === 'srcset') {
                            value = String(value).split(',').map(candidate => {
                                const [url, ...size] = candidate.trim().split(/\\s+/);
                                return [rewriteImageUrl(url), ...size].join(' ');
                            }).join(', ');
                        }
                        return originalSetAttribute.call(this, name, value);
                    };
                    // Toss registers its service worker at /service-worker.js.
                    // Since this proxied document has the dashboard origin,
                    // register a same-origin relay URL instead of the Toss URL
                    // resolved through the <base> element.
                    if (navigator.serviceWorker && navigator.serviceWorker.register) {
                        const serviceWorkerContainer = navigator.serviceWorker;
                        const originalRegister = serviceWorkerContainer.register.bind(serviceWorkerContainer);
                        const registerTossWorkerLocally = (scriptURL, options = {}) => {
                            const requestedScriptURL = String(scriptURL);
                            let requestedScope = options.scope || '(default)';
                            try {
                                const workerUrl = new URL(String(scriptURL), document.baseURI);
                                if (workerUrl.hostname === 'www.tossinvest.com' && workerUrl.pathname === '/service-worker.js') {
                                    scriptURL = window.location.origin + workerUrl.pathname + workerUrl.search;
                                }
                                const rewrittenOptions = { ...options };
                                if (rewrittenOptions.scope) {
                                    const scopeUrl = new URL(rewrittenOptions.scope, document.baseURI);
                                    if (scopeUrl.hostname === 'www.tossinvest.com') {
                                        rewrittenOptions.scope = window.location.origin + scopeUrl.pathname + scopeUrl.search;
                                    }
                                }
                                options = rewrittenOptions;
                            } catch (_) {}
                            const registration = originalRegister(scriptURL, options);
                            if (/service-worker\.js/i.test(requestedScriptURL)) {
                                console.info('[TossCalendarTrace] service worker registration requested', {
                                    requestedScriptURL,
                                    requestedScope,
                                    rewrittenScriptURL: String(scriptURL),
                                    rewrittenScope: options.scope || '(default)'
                                });
                                registration.then(
                                    result => console.info('[TossCalendarTrace] service worker registered', result.scope),
                                    error => console.error('[TossCalendarTrace] service worker registration failed', error)
                                );
                            }
                            return registration;
                        };
                        try {
                            Object.defineProperty(serviceWorkerContainer, 'register', {
                                configurable: true,
                                value: registerTossWorkerLocally
                            });
                        } catch (_) {
                            serviceWorkerContainer.register = registerTossWorkerLocally;
                        }
                    }
                })();
            </script>`;
            // Resolve Toss's relative resources on Toss, and install same-origin
            // History wrappers before the Next.js router initializes.
            html = html.replace(
                /<head([^>]*)>/i,
                `<head$1><style id="kiwoom-calendar-view-toggle-fix">[role="radiogroup"]:has(button[value="MONTH"]){position:sticky!important;right:8px!important;z-index:20!important}</style>${calendarProxyBootstrap}`
            );
            // The PWA manifest is not needed in the embedded calendar. Removing
            // it avoids a cross-origin manifest fetch under the Toss <base> URL.
            html = html.replace(/<link\b(?=[^>]*\brel=["']manifest["'])[^>]*>/gi, '');
            // Route the calendar page and its shared chunks through this host
            // so diagnostics and the same-origin API proxy apply to the code
            // that actually owns the calendar filter state.
            const forwardedProto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
            const forwardedHost = req.get('x-forwarded-host') || req.get('host');
            const publicOrigin = forwardedProto + '://' + forwardedHost;
            html = html.replace(
                /(src=["'])(\/assets\/v\d+\/_next\/static\/chunks\/[^"']+\.js)(["'])/gi,
                (_match, prefix, chunkPath, suffix) => prefix + publicOrigin + chunkPath + suffix
            );
        }
        res.removeHeader('X-Frame-Options');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.send(html);
    } catch (error) {
        console.error("❌ 토스 캘린더 프록시 에러:", error.message);
        res.status(500).send(`캘린더 로드 실패: ${error.message}`);
    }
});

// Relay Toss's root-scoped Service Worker from this origin so the proxied
// calendar can register it without violating the browser's same-origin rule.
app.get('/service-worker.js', async (req, res) => {
    try {
        const response = await axios.get('https://www.tossinvest.com/service-worker.js', {
            headers: {
                'User-Agent': req.get('user-agent') || 'Mozilla/5.0',
                'Accept': req.get('accept') || '*/*',
                'Accept-Language': req.get('accept-language') || 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
                'Referer': 'https://www.tossinvest.com/calendar'
            },
            responseType: 'arraybuffer',
            timeout: 15000,
            maxContentLength: 5 * 1024 * 1024,
            validateStatus: () => true
        });

        res.setHeader('Content-Type', response.headers['content-type'] || 'application/javascript; charset=utf-8');
        res.setHeader('Service-Worker-Allowed', '/');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.status(response.status).send(response.data);
    } catch (error) {
        console.error('[TossCalendar] service worker proxy error:', error.code || error.message);
        res.status(502).send('토스 캘린더 서비스 워커를 가져오지 못했습니다.');
    }
});

// 캘린더 앱의 비동기 API 요청을 같은 출처에서 전달한다. 대상 호스트를
// Toss 도메인으로 제한해 임의 URL 프록시로 사용되지 않도록 한다.
app.all('/api/toss_calendar_proxy', async (req, res) => {
    const session = getSessionFromRequest(req);
    if (!session) return res.status(401).json({ success: false, error: '로그인이 필요합니다.' });
    let targetUrl;
    try {
        targetUrl = new URL(req.query.url || '');
        const isTossHost = /(^|\.)tossinvest\.com$/i.test(targetUrl.hostname) || /(^|\.)toss\.im$/i.test(targetUrl.hostname);
        if (targetUrl.protocol !== 'https:' || !isTossHost) {
            return res.status(400).send('허용되지 않은 토스 캘린더 프록시 주소입니다.');
        }

        const forwardedHeaders = Object.fromEntries(
            Object.entries(req.headers).filter(([name]) => name.startsWith('x-') && name !== 'x-forwarded-for' && name !== 'x-forwarded-host' && name !== 'x-forwarded-proto')
        );
        const headers = {
            ...forwardedHeaders,
            'User-Agent': req.get('user-agent') || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': req.get('accept') || '*/*',
            'Accept-Language': req.get('accept-language') || 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
            'Origin': 'https://www.tossinvest.com',
            'Referer': 'https://www.tossinvest.com/calendar'
        };
        if (req.get('content-type')) headers['Content-Type'] = req.get('content-type');

        const response = await axios({
            url: targetUrl.href,
            method: req.method,
            headers,
            data: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body,
            responseType: 'arraybuffer',
            timeout: 15000,
            maxRedirects: 0,
            maxContentLength: 20 * 1024 * 1024,
            validateStatus: () => true
        });

        const contentType = response.headers['content-type'] || '';
        res.setHeader('X-Toss-Proxy-Status', String(response.status));
        res.setHeader('X-Toss-Proxy-Content-Type', contentType);
        console.log('[TossCalendar] ' + req.method + ' ' + targetUrl.hostname + targetUrl.pathname + ' -> ' + response.status + ' (' + (contentType || 'content-type 없음') + ')');
        if (response.headers['content-type']) res.setHeader('Content-Type', response.headers['content-type']);
        if (response.headers['cache-control']) res.setHeader('Cache-Control', response.headers['cache-control']);
        if (response.headers['location']) res.setHeader('Location', response.headers['location']);
        res.status(response.status).send(response.data);
    } catch (error) {
        const reason = error.response?.status || error.code || error.message;
        console.error('[TossCalendar] proxy error:', targetUrl ? targetUrl.hostname + targetUrl.pathname : 'URL parsing failed', reason);
        res.setHeader('X-Toss-Proxy-Error', String(reason).replace(/[^a-zA-Z0-9_.:-]/g, ' ').slice(0, 160));
        res.status(502).send('토스 캘린더 데이터를 가져오지 못했습니다.');
    }
});

// Toss's SharedWorker imports sibling webpack chunks by absolute /assets path.
// The worker runs under the dashboard origin, so relay only those JS chunks here.
app.get(/^\/assets\/v\d+\/_next\/static\/chunks\/.+\.js$/, async (req, res) => {
    try {
        const targetUrl = new URL(req.originalUrl, 'https://www.tossinvest.com');
        if (!/^\/assets\/v\d+\/_next\/static\/chunks\/[a-z0-9._%/-]+\.js$/i.test(targetUrl.pathname)) {
            return res.status(404).send('Toss calendar asset not found.');
        }

        const response = await axios.get(targetUrl.href, {
            headers: {
                'User-Agent': req.get('user-agent') || 'Mozilla/5.0',
                'Accept': req.get('accept') || '*/*',
                'Accept-Language': req.get('accept-language') || 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
                'Referer': 'https://www.tossinvest.com/calendar'
            },
            responseType: 'arraybuffer',
            timeout: 15000,
            maxContentLength: 10 * 1024 * 1024,
            validateStatus: () => true
        });

        let responseBody = response.data;
        const isCalendarPageChunk = /\/pages\/calendar-[^/]+\.js$/i.test(targetUrl.pathname);
        const isCalendarAppChunk = /\/pages\/_app-[^/]+\.js$/i.test(targetUrl.pathname);
        let isCalendarStateChunk = /\/9410-[^/]+\.js$/i.test(targetUrl.pathname);
        if (response.status === 200) {
            let script = Buffer.from(response.data).toString('utf8');
            const countryReducerMarker = 'case"SET_COUNTRY":return{...e,country:t.payload};case"SET_VIEW_TYPE"';
            const hasCalendarCountryReducer = script.includes(countryReducerMarker);
            if (hasCalendarCountryReducer) isCalendarStateChunk = true;
            if (isCalendarStateChunk || hasCalendarCountryReducer) {
                const countryReducerTrace = 'case"SET_COUNTRY":return(console.info("[TossCalendarTrace] SET_COUNTRY reducer",{previous:e.country,next:t.payload}),{...e,country:t.payload});case"SET_VIEW_TYPE"';
                const countrySetterMarker = 'o=(0,r.p)(e=>{t({type:"SET_COUNTRY",payload:e})})';
                const countrySetterTrace = 'o=(0,r.p)(e=>{console.info("[TossCalendarTrace] setCountry action",{value:e});t({type:"SET_COUNTRY",payload:e})})';
                const countryHookReturnMarker = 'return{category:e.category,country:e.country,viewType:e.viewType,stockCategory:e.stockCategory,setCategory:n,setCountry:o,setViewType:l,setStockCategory:c,resetFilters:u}';
                const countryHookReturnTrace = 'return((window.__tossCalendarCountryTrace!==e.country)&&(window.__tossCalendarCountryTrace=e.country,console.info("[TossCalendarTrace] country hook state",{country:e.country})),{category:e.category,country:e.country,viewType:e.viewType,stockCategory:e.stockCategory,setCategory:n,setCountry:o,setViewType:l,setStockCategory:c,resetFilters:u})';
                if (hasCalendarCountryReducer) {
                    script = script.replace(countryReducerMarker, countryReducerTrace);
                } else {
                    console.warn('[TossCalendarTrace] SET_COUNTRY reducer marker not found; Toss may have changed its bundle');
                }
                if (script.includes(countrySetterMarker)) {
                    script = script.replace(countrySetterMarker, countrySetterTrace);
                } else {
                    console.warn('[TossCalendarTrace] setCountry action marker not found; Toss may have changed its bundle');
                }
                if (script.includes(countryHookReturnMarker)) {
                    script = script.replace(countryHookReturnMarker, countryHookReturnTrace);
                } else {
                    console.warn('[TossCalendarTrace] country hook return marker not found; Toss may have changed its bundle');
                }
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                responseBody = script;
            }
            if (isCalendarPageChunk) {
            const hookMarker = 'ei=()=>{let{category';
            const queryMarker = 'queryFn:()=>X.FH.post(`${J.Q.CERT}${er(t,n)}`),refetchOnWindowFocus';
            const queryStatusMarker = 'i=(0,j.E)({queries:r}),s=i.map(e=>e.data);';
            const aiSummaryQueryMarker = /queryFn:\(\)=>X\.FH\.get\(`\$\{J\.Q\.CERT\}\$\{(\w+)\}`\),\.\.\.nk\.us\}\);(\w+)\.getKey/;
            // Handle country clicks at the group before nested controlled radio handlers.
            // Keep onValueChange for keyboard navigation; do not synthesize a second click.
            const countryFilterMarker = /onValueChange:e=>\{(\w+)\(e\),requestAnimationFrame\(\(\)=>\{(\w+)\((\w+)\)\}\)\},children:Object\.entries\(Q\.TP\)/;
            if (countryFilterMarker.test(script)) {
                script = script.replace(countryFilterMarker, (original, setCountry, scrollToDate, yearMonth) =>
                    'customProps:{root:{onClickCapture:event=>{const button=event.target.closest?.("button[role=radio]");if(!button||!event.currentTarget.contains(button)||button.disabled||button.getAttribute("aria-checked")==="true"||!["all","kr","us"].includes(button.value))return;event.preventDefault();event.stopPropagation();' + setCountry + '(button.value);requestAnimationFrame(()=>{' + scrollToDate + '(' + yearMonth + ')})}}},' + original);
                responseBody = script;
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            } else {
                console.warn('[TossCalendar] country click handler not found; Toss may have changed its bundle');
            }
            if (script.includes(hookMarker) && script.includes(queryMarker) && script.includes(queryStatusMarker)) {
                script = script
                    .replace(hookMarker, 'ei=()=>{console.info("[TossCalendarTrace] monthly hook invoked");let{category')
                    .replace(
                        queryMarker,
                        'queryFn:()=>{const targetUrl=`${J.Q.CERT}${er(t,n)}`;const proxyUrl=`${window.location.origin}/api/toss_calendar_proxy?url=${encodeURIComponent(targetUrl)}`;console.info("[TossCalendarTrace] monthly proxy request",{year:t,month:n,targetUrl});let status;const request=window.fetch(proxyUrl,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(async response=>{status=response.status;if(!response.ok)throw new Error(`Calendar proxy HTTP ${response.status}`);const payload=await response.json();return payload?.result??payload});request.then(result=>console.info("[TossCalendarTrace] monthly proxy resolved",{year:t,month:n,status,eventCount:result?.events?.length}),error=>console.error("[TossCalendarTrace] monthly proxy rejected",{year:t,month:n,message:error?.message}));return request},refetchOnWindowFocus'
                    )
                    .replace(
                        queryStatusMarker,
                        'i=(0,j.E)({queries:r}),s=(console.info("[TossCalendarTrace] monthly query states",i.map(query=>({status:query.status,fetchStatus:query.fetchStatus,error:query.error?.message}))),i.map(e=>e.data));'
                    );
                if (aiSummaryQueryMarker.test(script)) {
                    script = script.replace(
                        aiSummaryQueryMarker,
                        (_match, endpoint, hook) => 'queryFn:()=>{const targetUrl=`${J.Q.CERT}${' + endpoint + '}`;const proxyUrl=`${window.location.origin}/api/toss_calendar_proxy?url=${encodeURIComponent(targetUrl)}`;console.info("[TossCalendarTrace] weekly AI summary request",{targetUrl});let status;const request=window.fetch(proxyUrl).then(async response=>{status=response.status;if(!response.ok)throw new Error(`Calendar proxy HTTP ${response.status}`);const payload=await response.json();return payload?.result??payload});request.then(data=>console.info("[TossCalendarTrace] weekly AI summary resolved",{status,title:data?.title}),error=>console.error("[TossCalendarTrace] weekly AI summary rejected",{status,message:error?.message}));return request},...nk.us});' + hook + '.getKey'
                    );
                } else {
                    console.warn('[TossCalendarTrace] AI summary query marker not found; Toss may have changed its bundle');
                }
                responseBody = script;
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else {
                console.warn('[TossCalendarTrace] calendar bundle markers not found; Toss may have changed its bundle');
            }
            }
            if (isCalendarAppChunk) {
                const segmentedControlCommitMarker = 'return(0,u.jsx)(y,{value:{value:C,size:c,fit:f},children:';
                const segmentedControlCommitTrace = '(window.__tossCalendarPendingCountryClick&&window.__tossCalendarPendingCountryClick.value===d&&!window.__tossCalendarPendingCountryClick.controlRendered&&(window.__tossCalendarPendingCountryClick.controlRendered=true,console.info("[TossCalendarTrace] country click control render",{...window.__tossCalendarPendingCountryClick,prop:d,value:C})),(0,l.useEffect)(()=>{if("kr"===d||"kr"===C){const radios=[...document.querySelectorAll(\'button[role="radio"][value="kr"]\')].map(b=>({checked:b.getAttribute("aria-checked"),selected:b.getAttribute("data-seg-selected")}));console.info("[TossCalendarTrace] segmented control commit",{prop:d,value:C,radios})}},[d,C]));return(0,u.jsx)(y,{value:{value:C,size:c,fit:f},children:';
                if (script.includes(segmentedControlCommitMarker)) {
                    script = script.replace(segmentedControlCommitMarker, segmentedControlCommitTrace);
                    const segmentedItemMarker = 'return(0,u.jsx)(h.root,{ref:t,...c({value:d,disabled:a,className:x({fit:y,size:m}),...{[f]:d===p?"true":void 0}}),children:';
                    const segmentedItemTrace = '(window.__tossCalendarPendingCountryClick&&window.__tossCalendarPendingCountryClick.value===p&&d===p&&!window.__tossCalendarPendingCountryClick.itemRendered&&(window.__tossCalendarPendingCountryClick.itemRendered=true,console.info("[TossCalendarTrace] country click item render",{...window.__tossCalendarPendingCountryClick,item:d,groupValue:p,selected:d===p})));return(0,u.jsx)(h.root,{ref:t,...c({value:d,disabled:a,className:x({fit:y,size:m}),...{[f]:d===p?"true":void 0}}),children:';
                    if (script.includes(segmentedItemMarker)) {
                        script = script.replace(segmentedItemMarker, segmentedItemTrace);
                    } else {
                        console.warn('[TossCalendarTrace] segmented control item marker not found; Toss may have changed its bundle');
                    }
                    responseBody = script;
                    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                } else {
                    console.warn('[TossCalendarTrace] segmented control commit marker not found; Toss may have changed its bundle');
                }
            }
        }

        if (response.headers['content-type']) res.setHeader('Content-Type', response.headers['content-type']);
        if (!isCalendarPageChunk && !isCalendarStateChunk && !isCalendarAppChunk && response.headers['cache-control']) res.setHeader('Cache-Control', response.headers['cache-control']);
        res.status(response.status).send(responseBody);
    } catch (error) {
        console.error('[TossCalendar] worker chunk proxy error:', error.code || error.message);
        res.status(502).send('토스 캘린더 워커 스크립트를 가져오지 못했습니다.');
    }
});

/**
 * ADR 데이터 프록시 API (CORS 방지용)
 */
app.get('/api/risk/volatility', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await volatilityService.query(req.query.range || '1y')); }
    catch (error) { res.status(error.status || 502).json({ error: error.message }); }
});
app.get('/api/risk/breadth', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await breadthService.query(req.query)); }
    catch (error) { res.status(error.status || 502).json({ error: error.message }); }
});
app.get('/api/risk/sentiment', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await sentimentService.query(req.query.range || '1y')); }
    catch (error) { res.status(error.status || 502).json({ error: error.message }); }
});


// Each chart receives a slice of the shared index series (indexCandleStore, defined above).
app.get('/api/adr/candles', async (req, res) => {
    const market = req.query.market || 'kospi', mode = req.query.mode || 'minute';
    const from = String(req.query.from || ''), to = String(req.query.to || '');
    if (!['kospi', 'kosdaq'].includes(market) || !['day', 'minute'].includes(mode) || !/^\d{8}$/.test(from) || !/^\d{8}$/.test(to) || from > to) return res.status(400).json({ error: 'Invalid candle query' });
    try {
        res.set('Cache-Control', 'no-store').json(await indexCandleStore.range({ market, mode, from, to }));
    } catch (_) {
        res.status(502).json({ error: '시장 지수 캔들 조회 실패' });
    }
});

// 단독 ADR 카드는 2026-11-21에 지웠다(ADR은 ADR 및 52주 신고/신저 카드). /api/adr/history · /api/adr/today와 data/adr-minutes 저장도 함께 뺐다.

function readAuthorizedEmails() {
    try {
        const parsed = JSON.parse(fs.readFileSync(AUTHORIZED_EMAILS_FILE, 'utf8'));
        if (Array.isArray(parsed)) return parsed.map(email => String(email).trim().toLowerCase()).filter(Boolean);
    } catch (error) {
        if (error.code !== 'ENOENT') console.error('[Auth] Could not read authorized email list:', error.message);
    }
    return [];
}

function writeAuthorizedEmails(emails) {
    const uniqueEmails = [...new Set(emails.map(email => String(email).trim().toLowerCase()).filter(Boolean))];
    const tempFile = `${AUTHORIZED_EMAILS_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(uniqueEmails, null, 2), 'utf8');
    fs.renameSync(tempFile, AUTHORIZED_EMAILS_FILE);
}

function getSessionFromRequest(req) {
    const cookieHeader = req.headers.cookie || '';
    const sessionCookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith('azikanbal_session='));
    if (!sessionCookie) return null;
    let sessionId;
    try { sessionId = decodeURIComponent(sessionCookie.slice('azikanbal_session='.length)); } catch { return null; }
    const session = authSessionStore.get(sessionId);
    if (!session) return null;
    if (req.res && !req.res.headersSent) setAuthCookie(req, req.res, sessionId, session.expiresAt);
    return { ...session, isAdmin: Boolean(AUTH_ADMIN_EMAIL && session.email === AUTH_ADMIN_EMAIL) };
}

function setAuthCookie(req, res, sessionId, expiresAt) {
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.setHeader('Set-Cookie', `azikanbal_session=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))}${secure ? '; Secure' : ''}`);
}

app.post('/api/auth/login', async (req, res) => {
    const credential = req.body?.credential;
    if (typeof credential !== 'string' || !credential) {
        return res.status(400).json({ success: false, error: 'Google 로그인 자격 증명이 필요합니다.' });
    }
    try {
        const tokenResponse = await axios.get('https://oauth2.googleapis.com/tokeninfo', {
            params: { id_token: credential },
            timeout: 8000
        });
        const claims = tokenResponse.data;
        const email = String(claims.email || '').trim().toLowerCase();
        const verified = claims.email_verified === true || claims.email_verified === 'true';
        const expiresAt = Number(claims.exp) * 1000;
        if (claims.aud !== GOOGLE_OAUTH_CLIENT_ID || !email || !verified || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
            return res.status(401).json({ success: false, error: 'Google 계정 인증을 확인할 수 없습니다.' });
        }
        const isAdmin = email === AUTH_ADMIN_EMAIL;
        if (!isAdmin && !readAuthorizedEmails().includes(email)) {
            return res.status(403).json({ success: false, error: '이 Google 이메일은 서비스 로그인 허용 목록에 없습니다.' });
        }
        const { token: sessionId, session } = authSessionStore.create({ email, name: String(claims.name || ''), picture: String(claims.picture || '') });
        setAuthCookie(req, res, sessionId, session.expiresAt);
        res.set('Cache-Control', 'no-store');
        return res.json({ success: true, user: { email, name: session.name, picture: session.picture, isAdmin, reauthenticateAt: session.reauthenticateAt } });
    } catch (error) {
        console.error('[Auth] Google ID token verification failed:', error.response?.data || error.message);
        return res.status(401).json({ success: false, error: 'Google 계정 확인에 실패했습니다. 다시 로그인해 주세요.' });
    }
});

app.get('/api/auth/session', (req, res) => {
    const session = getSessionFromRequest(req);
    if (!session) return res.status(401).json({ authenticated: false });
    res.set('Cache-Control', 'no-store');
    res.json({
        authenticated: true,
        user: { email: session.email, name: session.name, picture: session.picture, isAdmin: session.isAdmin, reauthenticateAt: session.reauthenticateAt }
    });
});

app.post('/api/auth/logout', (req, res) => {
    const cookieHeader = req.headers.cookie || '';
    const sessionCookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith('azikanbal_session='));
    if (sessionCookie) {
        try { authSessionStore.remove(decodeURIComponent(sessionCookie.slice('azikanbal_session='.length))); }
        catch { return res.status(503).json({ error: '로그아웃 저장 실패. 다시 시도해 주세요.' }); }
    }
    res.setHeader('Set-Cookie', 'azikanbal_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    res.json({ success: true });
});

function requireAdmin(req, res, next) {
    if (!req.authUser?.isAdmin) return res.status(403).json({ success: false, error: '허용 이메일 관리 권한이 없습니다.' });
    next();
}

// 수능일(개장 지연) 설정(2026-11-20): 설정 창에서 입력 → calendar.json의 openDelays. 보기는 로그인 사용자, 바꾸기는 관리자만.
function examDaysView(){const D=require('./market-open-delay'),saved=tradingSession.openDelays();
    return Object.entries(D.table()).filter(([,v])=>v?.reason==='수능').sort(([a],[b])=>b.localeCompare(a)).map(([date,v])=>({date,open:v.open,close:v.close,source:Object.hasOwn(saved,date)?'settings':'code'}));}
app.get('/api/trading-session/exam-days',(req,res)=>res.set('Cache-Control','no-store').json({success:true,days:examDaysView(),canEdit:Boolean(req.authUser?.isAdmin)}));
app.post('/api/trading-session/exam-days',requireAdmin,(req,res)=>{
    try{tradingSession.setExamDay(String(req.body?.date||''));fileLog(`[개장 지연] 수능일 등록 ${req.body?.date} (${req.authUser.email})`);res.json({success:true,days:examDaysView(),canEdit:true});}
    catch(error){res.status(error.status||500).json({success:false,error:error.status?error.message:'수능일을 저장하지 못했습니다.'});}
});
app.delete('/api/trading-session/exam-days/:date',requireAdmin,(req,res)=>{
    try{tradingSession.removeExamDay(String(req.params.date));fileLog(`[개장 지연] 수능일 삭제 ${req.params.date} (${req.authUser.email})`);res.json({success:true,days:examDaysView(),canEdit:true});}
    catch(error){res.status(error.status||500).json({success:false,error:error.status?error.message:'수능일을 삭제하지 못했습니다.'});}
});
app.get('/api/auth/users', requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, emails: [...new Set([AUTH_ADMIN_EMAIL, ...readAuthorizedEmails()])].filter(Boolean) });
});

app.post('/api/auth/users', requireAdmin, (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, error: '유효한 이메일 주소를 입력해 주세요.' });
    }
    if (email === AUTH_ADMIN_EMAIL || readAuthorizedEmails().includes(email)) {
        return res.status(409).json({ success: false, error: '이미 등록된 이메일입니다.' });
    }
    writeAuthorizedEmails([...readAuthorizedEmails(), email]);
    res.json({ success: true, emails: [...new Set([AUTH_ADMIN_EMAIL, ...readAuthorizedEmails()])].filter(Boolean) });
});

app.delete('/api/auth/users/:email', requireAdmin, (req, res) => {
    const email = decodeURIComponent(req.params.email).trim().toLowerCase();
    if (email === AUTH_ADMIN_EMAIL) return res.status(400).json({ success: false, error: '초기 관리자 계정은 이 화면에서 삭제할 수 없습니다.' });
    const emails = readAuthorizedEmails();
    if (!emails.includes(email)) return res.status(404).json({ success: false, error: '등록된 이메일을 찾을 수 없습니다.' });
    writeAuthorizedEmails(emails.filter(item => item !== email));
    authSessionStore.revoke(email);
    res.json({ success: true, emails: [...new Set([AUTH_ADMIN_EMAIL, ...readAuthorizedEmails()])].filter(Boolean) });
});


/**
 * Finviz 이미지 프록시 API (CORS 방지용)
 */
app.get('/api/finviz-image', async (req, res) => {
    console.log("🚀 [API START] /api/finviz-image 요청 발생");
    try {
        const imageUrl = req.query.url;
        if (!imageUrl) {
            return res.status(400).json({ error: "URL 파라미터가 필요합니다." });
        }

        const response = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
            timeout: 10000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Referer': 'https://finviz.com/'
            }
        });

        // 이미지 타입 설정
        const contentType = response.headers['content-type'] || 'image/png';
        res.set('Content-Type', contentType);
        res.set('Cache-Control', 'public, max-age=300'); // 5분 캐시
        res.send(response.data);

        console.log("✅ Finviz 이미지 획득 성공");
    } catch (error) {
        console.error("❌ Finviz 이미지 프록시 에러:", error.message);
        res.status(500).json({ error: "이미지를 가져오는데 실패했습니다.", details: error.message });
    }
});

/**
 * TradingEconomics API 프록시 (CORS 방지용)
 * 환율, 금리 등 경제 지표 데이터 제공
 */
let activeBrowsers = 0; // 동시에 실행 중인 브라우저 수
const MAX_BROWSERS = 1; // 1GB Oracle Cloud에서는 Chrome 1개만 허용

// Trading Economics rows are stored on disk by macroSeries (below); this only fetches them.
// Trading Economics scrape timing. The chart can take well over 30 s to appear on the Oracle server's small CPU
// (2026-11-08: every scrape there failed at the old 30 s limit), so allow 120 s; the request itself is answered
// within 45 s by macro-series-cache and the scrape keeps going in the background.
const TE_CHART_WAIT_MS = 120000;
const TE_SKIP_TYPES = new Set(['image', 'media', 'font']);
const TE_SKIP_URL = /prebid|\/chat\.js|gpt\.js|adsbygoogle|quantserve|facebook|twitter|onetrust|cookielaw/i;
// After a period button click, wait until the chart's point count has changed from `before` and stayed the
// same for two more checks (data loaded and drawn), at most maxMs. Returns the last extracted points.
async function waitForSettledPoints(page, extractPoints, before, maxMs = 45000) {
    const started = Date.now();
    let last = null, lastCount = -1, stable = 0;
    while (Date.now() - started < maxMs) {
        await new Promise(r => setTimeout(r, 1000));
        last = await page.evaluate(extractPoints).catch(() => null);
        const count = last?.length || 0;
        // Unchanged from before for 8 s: the click did not change the range (already shown), stop waiting.
        if (count > 0 && (count !== before || Date.now() - started > 8000) && count === lastCount) { if (++stable >= 2) break; } else stable = 0;
        lastCount = count;
    }
    return last;
}

async function fetchTradingEconomics(originalUrl, duration) {
        const targetUrl = originalUrl;
        if (targetUrl.includes('tradingeconomics.com') && !targetUrl.includes('api.tradingeconomics.com')) {
            console.log(`   -> Scraping Mode (v28): ${originalUrl}`);

            let browser = null;
            let browserSlotTaken = false;
            try {
                // Semaphore for active browsers
                // 대기 한도(45초)를 넘으면 Chrome을 추가로 띄우지 않고 실패 처리 (nginx 60초 제한보다 짧게)
                let waitCount = 0;
                while (activeBrowsers >= MAX_BROWSERS && waitCount < 45) {
                    await new Promise(r => setTimeout(r, 1000));
                    waitCount++;
                }
                if (activeBrowsers >= MAX_BROWSERS) {
                    throw new Error('브라우저 사용량이 많아 잠시 후 다시 시도해 주세요.');
                }
                activeBrowsers++;
                browserSlotTaken = true;

                browser = await puppeteer.launch({
                    headless: "new",
                    timeout: 60000,
                    args: [
                        '--no-sandbox',
                        '--disable-setuid-sandbox',
                        '--disable-dev-shm-usage',
                        '--disable-gpu',
                        '--disable-blink-features=AutomationControlled',
                        '--window-size=1920,1080'
                    ]
                });

                const page = await browser.newPage();
                page.setDefaultTimeout(60000); // v30.9.10: Set explicit 60s timeout for Puppeteer
                await page.setViewport({ width: 1920, height: 1080 });

                // Stealth
                await page.evaluateOnNewDocument(() => {
                    Object.defineProperty(navigator, 'webdriver', { get: () => false });
                });

                await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36');

                // 0. Block Ads and Analytics for stability
                await page.setRequestInterception(true);
                // Oracle's E2.1.Micro has about 1/8 of a CPU: ad bidding, chat, images and fonts cost seconds of
                // script time there and nothing for the chart (data comes from mk.min.js + highstock + /token).
                page.on('request', (request) => {
                    const url = request.url();
                    if (TE_SKIP_TYPES.has(request.resourceType()) || TE_SKIP_URL.test(url) ||
                        url.includes('google-analytics') || url.includes('googletagmanager') || url.includes('doubleclick') || url.includes('ads') || url.includes('tracker')) {
                        request.abort();
                    } else {
                        request.continue();
                    }
                });

                // 1. Initial Load (Use 'commit' for speed and resilience to frame detachment)
                let retryCount = 0;
                while (retryCount < 2) {
                    try {
                        console.log(`   🌐 Navigating... (Attempt ${retryCount + 1})`);
                        await page.goto(originalUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }); // v30.9.12: Increased to 60s
                        break;
                    } catch (e) {
                        retryCount++;
                        if (retryCount >= 2) throw e;
                        await new Promise(r => setTimeout(r, 2000));
                    }
                }

                // 2. Wait for chart container
                await page.waitForSelector('.highcharts-container', { timeout: TE_CHART_WAIT_MS });
                await new Promise(r => setTimeout(r, 1000)); // v30.9.15: Reduced from 2s

                const extractPoints = () => {
                    const map = new Map();
                    if (!window.Highcharts || !window.Highcharts.charts || window.Highcharts.charts.length === 0) return null;
                    const tomorrow = Date.now() + 3600000;

                    // v30.22: Target only the primary chart to avoid collision with related/crosses charts
                    // Usually the main chart is in #chart, .chart, or .iChart-container
                    let primaryChart = null;
                    
                    // Try to guess the ticker from the URL or page meta/title for more accurate targeting
                    const url = window.location.href;
                    let ticker = "";
                    if (url.includes("2-year-note-yield")) ticker = "gjgb2y";
                    else if (url.includes("government-bond-yield")) ticker = "gjgb10";
                    
                    const mainContainers = document.querySelectorAll('#chart, .chart, .iChart-container, .table-unit');
                    
                    if (mainContainers.length > 0) {
                        for (const container of mainContainers) {
                            // Check if this container has a chart
                            const chart = window.Highcharts.charts.find(c => c && c.renderTo && container.contains(c.renderTo));
                            if (chart) {
                                // If we have a ticker, check if any series name contains it (TE often uses stickers in hidden fields or names)
                                if (ticker) {
                                    const hasTicker = chart.series.some(s => 
                                        (s.name && s.name.toLowerCase().includes(ticker)) || 
                                        (chart.renderTo && chart.renderTo.className && chart.renderTo.className.includes(ticker))
                                    );
                                    if (hasTicker) {
                                        primaryChart = chart;
                                        break;
                                    }
                                }
                                if (!primaryChart) primaryChart = chart; 
                                // Don't break yet if we are looking for a ticker match
                                if (!ticker) break;
                            }
                        }
                    }

                    // Fallback: pick the chart with most series/points if no container match
                    if (!primaryChart) {
                        primaryChart = window.Highcharts.charts.reduce((prev, curr) => {
                            const prevPoints = prev ? (prev.series ? prev.series.reduce((s, ser) => s + (ser.data ? ser.data.length : 0), 0) : 0) : 0;
                            const currPoints = curr ? (curr.series ? curr.series.reduce((s, ser) => s + (ser.data ? ser.data.length : 0), 0) : 0) : 0;
                            return (currPoints > prevPoints) ? curr : prev;
                        }, window.Highcharts.charts[0]);
                    }

                    if (!primaryChart || !primaryChart.series) return null;

                    primaryChart.series.forEach(series => {
                        const isProjection = (series.name && series.name.toLowerCase().includes('projection')) ||
                            (series.options.dashStyle && series.options.dashStyle !== 'Solid');

                        if (isProjection) return;
                        if (!series.data) return;

                        series.data.forEach(p => {
                            let x, y;
                            if (Array.isArray(p)) { x = p[0]; y = p[1]; }
                            else if (p && typeof p === 'object') { x = p.x; y = p.y; }

                            if (x !== undefined && y !== null && y !== undefined) {
                                if (x > tomorrow) return;
                                map.set(x, y);
                            }
                        });
                    });

                    return Array.from(map.entries()).map(([x, y]) => ({ x, y }));
                };

                // Add Step: Capture "Live" point from the page DOM (often more fresh than Highcharts)
                const extractLivePoint = () => {
                    try {
                        // v30.22: Target only the main price element, avoiding "Related" or "Crosses" tables
                        // Typically, the main price is in the header or has a specific ticker-based class
                        const url = window.location.href;
                        let ticker = "";
                        if (url.includes("2-year-note-yield")) ticker = "gjgb2y";
                        else if (url.includes("government-bond-yield")) ticker = "gjgb10";

                        if (ticker) {
                            // High priority: ticker-specific label in legend area
                            const tickerLabel = document.querySelector(`div.${ticker}\\:ind span.closeLabel, #Label-${ticker}`);
                            if (tickerLabel) {
                                const val = parseFloat(tickerLabel.textContent.replace(/,/g, ''));
                                if (!isNaN(val)) return { x: Date.now(), y: val };
                            }
                        }

                        // Medium priority: main header elements
                        const priceEl = document.querySelector('.table-unit .actual, .header-pricing #p, #last_value, .i-price-value');
                        if (priceEl) {
                            const val = parseFloat(priceEl.textContent.replace(/,/g, ''));
                            if (!isNaN(val)) return { x: Date.now(), y: val };
                        }
                    } catch (e) { }
                    return null;
                };

                let masterMap = new Map();

                // 2.5 Scroll to make sure the chart is initialized
                await page.evaluate(() => {
                    const chart = document.querySelector('#chart, .iChart-container');
                    if (chart) chart.scrollIntoView();
                });
                await new Promise(r => setTimeout(r, 2000));

                const robustClick = async (t) => {
                    return await page.evaluate((text) => {
                        const buttons = Array.from(document.querySelectorAll('button, a, span, div'))
                            .filter(el => {
                                const tr = el.textContent.trim();
                                return tr === text || tr === text.replace('Y', ' Y') || tr === text.replace('Y', ' Year');
                            });
                        if (buttons.length > 0) {
                            buttons[0].click();
                            return true;
                        }
                        return false;
                    }, t);
                };

                // 3. Stage 1: Historical Duration (e.g. 5Y, 10Y)
                if (duration && !duration.includes('1년')) {
                    let targetBtn = '5Y';
                    const yMatch = duration.match(/(\d+)\s*년/);
                    if (yMatch) {
                        const count = parseInt(yMatch[1]);
                        if (count >= 10) targetBtn = '10Y';
                        else if (count >= 5) targetBtn = '5Y';
                    } else if (duration.toLowerCase().includes('max') || duration.toLowerCase().includes('전체')) {
                        targetBtn = 'MAX';
                    }

                    console.log(`   🎯 Stage 1: History (${targetBtn})...`);
                    const before = (await page.evaluate(extractPoints))?.length || 0;
                    const clicked = await robustClick(targetBtn);
                    if (clicked) {
                        const history = await waitForSettledPoints(page, extractPoints, before);
                        if (history && history.length > 0) {
                            console.log(`   📊 Captured ${history.length} points (History Stage)`);
                            history.forEach(p => masterMap.set(p.x, p.y));
                        }
                    }
                }

                // 4. Stage 2: Daily (1Y) Resolution
                console.log('   📡 Stage 2: Daily (1Y) Resolution...');
                const before1Y = (await page.evaluate(extractPoints))?.length || 0;
                const clicked1Y = await robustClick('1Y');
                if (clicked1Y) {
                    await page.evaluate(() => {
                        if (window.Highcharts && window.Highcharts.charts) {
                            window.Highcharts.charts.forEach(c => {
                                if (c.series) c.series.forEach(s => s.update({ dataGrouping: { enabled: false } }, false));
                                c.redraw();
                            });
                        }
                    });
                    const daily = await waitForSettledPoints(page, extractPoints, before1Y);
                    if (daily && daily.length > 0) {
                        console.log(`   📊 Captured ${daily.length} points (Daily Stage)`);
                        daily.forEach(p => masterMap.set(p.x, p.y));
                    }
                }

                // 5. Stage 3: Live Point (Freshest)
                const live = await page.evaluate(extractLivePoint);
                if (live) {
                    masterMap.set(live.x, live.y);
                }

                if (masterMap.size === 0) throw new Error('데이터 획득 실패');

                const finalData = Array.from(masterMap.entries())
                    .sort((a, b) => a[0] - b[0])
                    .map(([x, y]) => ({ DateTime: new Date(x).toISOString(), Value: y }));

                console.log(`   ✅ Success: Merged total ${masterMap.size} points.`);
                return finalData;

            } catch (e) {
                console.error(`   ❌ Scraping error: ${e.message}`);
                retainedLogs.append('puppeteer_debug.log', `   ❌ ${e.message}`);
                throw e;
            } finally {
                if (browser) {
                    await Promise.race([
                        browser.close().catch(() => { }),
                        new Promise(r => setTimeout(r, 10000))
                    ]);
                    try { browser.process()?.kill('SIGKILL'); } catch (e) { /* 이미 종료됨 */ }
                }
                if (browserSlotTaken) activeBrowsers = Math.max(0, activeBrowsers - 1);
            }
        }

        // --- Fallback (API Mode) ---
        const response = await axios.get(originalUrl, {
            timeout: 15000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
                'Referer': 'https://tradingeconomics.com/'
            }
        });

        let data = response.data; // v30.9.11: RESTORED definition
        if (typeof data === 'string') {
            try { data = JSON.parse(data.trim()); } catch (e) { }
        }
        if (!Array.isArray(data)) throw new Error('TradingEconomics API가 배열이 아닌 응답을 돌려줬습니다');
        return data;
}

app.get('/api/trading-economics', async (req, res) => {
    let originalUrl = req.query.url;
    const duration = req.query.duration || ''; // e.g., '10년'
    const force = req.query.force_refresh === 'true' || req.query.force_refresh === '1';
    if (!originalUrl) return res.status(400).json({ error: "URL 파라미터가 필요합니다." });
    originalUrl = originalUrl.replace(/([^:]\/)\/+/g, '$1');
    try {
        const result = await macroSeries.get('te', { url: originalUrl, duration }, { force });
        console.log(`📡 [TE] ${originalUrl} (${duration || 'default'}${force ? ', force' : ''}): ${result.status}, ${result.rows.length} points`);
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, data: result.rows, cacheStatus: result.status, fetchedAt: result.fetchedAt, historyAt: result.historyAt });
    } catch (error) {
        if (error.pending) return res.status(202).json({ success: false, pending: true, error: error.message });
        console.error(`   ❌ TE Proxy Error: ${error.message}`);
        res.status(500).json({ success: false, error: "데이터 획득 실패", details: error.message });
    }
});

/**
 * Stored macro series (FRED, ECOS, Trading Economics): see macro-series-cache.js.
 * Requests are answered from data/macro-series; the whole history is refetched every day at 07:20 KST.
 */
const FRED_PERIODS = { '10y': 3650, '5y': 1825, '2y': 730, '1y': 365, '6m': 180 };
function fredPeriodStartDate(period, endDate = new Date()) {
    const startDate = new Date(endDate);
    startDate.setUTCDate(startDate.getUTCDate() - (FRED_PERIODS[period] || 365));
    return startDate.toISOString().slice(0, 10);
}

const FRED_MAX_CONCURRENT = 2;
let fredRunning = 0;
async function acquireFredSlot() {
    while (fredRunning >= FRED_MAX_CONCURRENT) {
        await new Promise(r => setTimeout(r, 200));
    }
    fredRunning++;
}
function releaseFredSlot() { fredRunning = Math.max(0, fredRunning - 1); }

async function fetchFredRows(seriesId, period, startDate) {
    const runPython = command => new Promise((resolve, reject) => {
        execFile(command, ['fred_api.py', seriesId, period, startDate], { cwd: __dirname, maxBuffer: 4 * 1024 * 1024, timeout: 120000 }, (error, stdout, stderr) => {
            if (error) return reject(Object.assign(error, { stderr, command }));
            if (stderr && !stderr.includes('Warning')) fileLog('[FRED] Stderr: ' + stderr);
            try {
                const jsonStart = stdout.indexOf('{');
                const jsonEnd = stdout.lastIndexOf('}');
                if (jsonStart === -1 || jsonEnd === -1) throw new Error('No JSON object found in stdout');
                resolve(JSON.parse(stdout.substring(jsonStart, jsonEnd + 1)));
            } catch (parseError) {
                reject(new Error('Invalid output from FRED script: ' + parseError.message));
            }
        });
    });
    const executePython = async command => {
        await acquireFredSlot();
        try { return await runPython(command); }
        finally { releaseFredSlot(); }
    };
    // 오라클(리눅스)에는 python3만 있어 처음부터 python3를 쓰고, Windows(로컬)는 python부터 쓴다(2026-11-29).
    const [first, second] = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
    let result;
    try { result = await executePython(first); }
    catch (firstError) {
        console.warn(`[FRED] ${first} failed, retrying with ${second}: ` + firstError.message);
        try { result = await executePython(second); }
        catch (error) {
            fileLog('[FRED] Fetch failed for ' + seriesId + ': ' + error.message + '; stderr: ' + (error.stderr || ''));
            throw error;
        }
    }
    if (!result.success || !Array.isArray(result.data)) throw new Error(result.error || 'FRED returned an invalid response');
    return result.data
        .filter(row => row && typeof row.date === 'string' && Number.isFinite(Number(row.value)))
        .map(row => ({ date: row.date, value: Number(row.value) }));
}

// cycle 'D'(일별, 기본) 또는 'M'(월별: 경기 탭 선행 신호의 경기종합지수 · 수출금액, 2026-11-29). 월별 행의 날짜는 그 달 1일.
async function fetchEcosRows(table, item, startDay, cycle = 'D') {
    const apiKey = process.env.ECOS_APIKEY;
    if (!apiKey) throw new Error('ECOS_APIKEY가 설정되지 않았습니다.');
    const compact = day => day.replaceAll('-', '');
    const end = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const monthly = cycle === 'M', span = day => monthly ? compact(day).slice(0, 6) : compact(day);
    // numOfdata 100000: all rows of the range in one call.
    const url = `https://ecos.bok.or.kr/api/StatisticSearch/${apiKey}/json/kr/1/100000/${encodeURIComponent(table)}/${monthly ? 'M' : 'D'}/${span(startDay)}/${span(end)}/${encodeURIComponent(item)}`;
    const response = await axios.get(url, { timeout: 30000 });
    const result = response.data;
    if (result?.StatisticSearch?.row) {
        if (monthly) return result.StatisticSearch.row
            .filter(row => /^\d{6}$/.test(String(row.TIME)) && Number.isFinite(parseFloat(row.DATA_VALUE)))
            .map(row => ({ date: `${row.TIME.slice(0, 4)}-${row.TIME.slice(4, 6)}-01`, value: parseFloat(row.DATA_VALUE) }));
        return result.StatisticSearch.row
            .filter(row => /^\d{8}$/.test(String(row.TIME)) && Number.isFinite(parseFloat(row.DATA_VALUE)))
            .map(row => ({ date: `${row.TIME.slice(0, 4)}-${row.TIME.slice(4, 6)}-${row.TIME.slice(6, 8)}`, value: parseFloat(row.DATA_VALUE) }));
    }
    const status = result?.RESULT || result?.StatisticSearch?.RESULT || {};
    if (status.CODE === 'INFO-200') return []; // 해당하는 데이터가 없습니다
    throw new Error(`ECOS ${status.CODE || 'Unknown'}: ${status.MESSAGE || '응답 형식 오류'}`);
}

let teScrapeQueue = Promise.resolve();
const macroSeries = require('./macro-series-cache').createMacroSeriesCache({
    directory: path.join(__dirname, 'data', 'macro-series'),
    log: message => { console.log(message); fileLog(message); },
    sources: {
        fred: {
            keyOf: p => `${p.seriesId}_${p.period}`,
            fullFrom: (p, time) => fredPeriodStartDate(p.period, new Date(time)),
            fetch: (p, from) => fetchFredRows(p.seriesId, p.period, from),
            policy: { wait: 8000, forceWait: 45000 }
        },
        ecos: {
            // 일별 계열의 키는 예전 그대로(저장 파일 유지), 월별만 _M을 붙인다.
            keyOf: p => `${p.table}_${p.item}${p.cycle === 'M' ? '_M' : ''}`,
            fullFrom: p => p.start,
            fetch: (p, from) => fetchEcosRows(p.table, p.item, from, p.cycle),
            widen: (stored, requested) => requested.start < stored.start ? { ...stored, start: requested.start } : null,
            policy: { wait: 8000, forceWait: 30000 }
        },
        te: {
            keyOf: p => `${p.url}|${p.duration}`,
            // Chrome scrape, about 20 s per series: never make the screen wait unless 조회 asks for it.
            // One scrape at a time, so background refreshes of several stale series do not fail on the browser slot.
            fetch: p => { const job = teScrapeQueue.then(() => fetchTradingEconomics(p.url, p.duration)); teScrapeQueue = job.catch(() => {}); return job; },
            dayOf: row => { const v = row?.DateTime ?? row?.Date ?? row?.date; const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString().slice(0, 10) : ''; },
            idOf: row => String(row?.DateTime ?? row?.Date ?? row?.date),
            policy: { wait: 0, forceFresh: 30 * 60000, forceWait: 45000 }
        }
    }
});
// Rows saved by the previous FRED cache (data/fred-cache/cache.json) are reused once.
if (!macroSeries.hasSource('fred')) {
    try {
        const oldFile = path.join(__dirname, 'data', 'fred-cache', 'cache.json');
        const old = fs.existsSync(oldFile) ? JSON.parse(fs.readFileSync(oldFile, 'utf8')) : {};
        let imported = 0;
        for (const [key, entry] of Object.entries(old || {})) {
            const match = key.match(/^(.+)_(10y|5y|2y|1y|6m)$/);
            if (!match || !Array.isArray(entry?.data)) continue;
            if (macroSeries.importEntry('fred', { seriesId: match[1], period: match[2] }, entry.data,
                { fetchedAt: Date.parse(entry.updatedAt) || 0, lastUsedAt: Date.parse(entry.lastUsedAt) || 0 })) imported++;
        }
        if (imported) console.log(`[MacroSeries] Imported ${imported} series from data/fred-cache`);
    } catch (error) { fileLog('[MacroSeries] FRED cache import: ' + error.message); }
}
macroSeries.start();

app.get('/api/fred', async (req, res) => {
    const seriesId = String(req.query.series_id || '');
    const periodAliases = { '10년': '10y', '5년': '5y', '2년': '2y', '1년': '1y', '6개월': '6m' };
    const rawPeriod = String(req.query.period || '1y').toLowerCase();
    const period = periodAliases[rawPeriod] || (Object.hasOwn(FRED_PERIODS, rawPeriod) ? rawPeriod : '1y');
    const force = req.query.force_refresh === 'true' || req.query.force_refresh === '1';
    if (!/^[A-Za-z0-9_.-]+$/.test(seriesId)) {
        return res.status(400).json({ success: false, error: 'A valid series_id is required' });
    }
    try {
        const result = await macroSeries.get('fred', { seriesId, period }, { force });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, data: result.rows, cacheStatus: result.status, fetchedAt: result.fetchedAt, historyAt: result.historyAt, ...(result.refreshError ? { refreshError: result.refreshError } : {}) });
    } catch (error) {
        if (error.pending) return res.status(202).json({ success: false, pending: true, error: error.message });
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * 사용자 설정 저장 및 불러오기 API
 */
const SETTINGS_FILE = migrateSettingsNames(__dirname);
let backgroundSettingsStamp=null,backgroundSettingsCache={};
function readBackgroundSettings(){
    try{
        const stat=fs.statSync(SETTINGS_FILE),stamp=stat.mtimeMs+':'+stat.size;
        if(stamp!==backgroundSettingsStamp){backgroundSettingsCache=JSON.parse(fs.readFileSync(SETTINGS_FILE,'utf8'));backgroundSettingsStamp=stamp;}
    }catch(error){if(error.code!=='ENOENT')throw error;backgroundSettingsCache={};}
    return {...backgroundSettingsCache,backgroundSupply:supplyService.summary()};
}
const backgroundRefreshService=require('./background-refresh').createBackgroundRefresh({
    directory:path.join(__dirname,'data','background-refresh'),readSettings:readBackgroundSettings,policy:tradingSession,
    setStocks:codes=>lsTurnoverData.setBackgroundStocks(codes),
    execute:require('./background-refresh').createJobExecutor(app,{email:AUTH_ADMIN_EMAIL,isAdmin:true})
});
require('./background-refresh').mountBackgroundRoutes(app,backgroundRefreshService,req=>Boolean(getSessionFromRequest(req)));
require('./browser-live-check').mountBrowserLiveCheck(app,{directory:path.join(__dirname,'outputs','browser-live-check-20261102'),background:backgroundRefreshService});
const MEMO_BACKUP_FILE = path.join(__dirname, 'user_settings.memo-backup.json');
const QUICK_NOTE_FILE = path.join(__dirname, 'user_settings.quick-note.json');
// Note limit (2026-11-17): the whole save request (text + delta incl. pasted images) as UTF-8 JSON, 10 MiB.
// Oracle nginx client_max_body_size must stay above this (11m) so the user gets this JSON message, not an nginx page.
const QUICK_NOTE_LIMIT_BYTES = 10 * 1024 * 1024;

app.post('/api/quick-note/window', (req, res) => {
    for (const [key, grant] of quickNoteGrants) if (grant.expiresAt < Date.now()) quickNoteGrants.delete(key);
    if (quickNoteGrants.size >= 1000) return res.status(429).json({ success: false });
    const token = crypto.randomBytes(32).toString('hex');
    quickNoteGrants.set(token, { cookie: req.headers.cookie, expiresAt: Date.now() + 86400000, connected: false });
    res.json({ success: true, token });
});
app.post('/api/quick-note/window-status', (req, res) => {
    const grant = quickNoteGrants.get(req.body?.token);
    res.json({ success: true, connected: !!grant?.connected });
});

function readQuickNote() {
    return fs.existsSync(QUICK_NOTE_FILE)
        ? JSON.parse(fs.readFileSync(QUICK_NOTE_FILE, 'utf8'))
        : { text: null, revision: 0 };
}

app.get('/api/quick-note', (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json({ success: true, ...readQuickNote(), limitBytes: QUICK_NOTE_LIMIT_BYTES }); }
    catch { res.status(500).json({ success: false, error: '노트를 불러오지 못했습니다.' }); }
});

app.post('/api/quick-note', (req, res) => {
    const { text, revision, delta = null } = req.body || {};
    if (typeof text !== 'string' || !Number.isSafeInteger(revision) || revision < 0) {
        return res.status(400).json({ success: false, error: '올바른 노트 내용과 버전이 필요합니다.' });
    }
    const bytes = Buffer.byteLength(JSON.stringify({ text, delta, revision }), 'utf8');
    if (bytes > QUICK_NOTE_LIMIT_BYTES) {
        return res.status(413).json({ success: false, limitBytes: QUICK_NOTE_LIMIT_BYTES, bytes, error: `노트가 한도(10 MB)를 넘었습니다(${(bytes / 1024 ** 2).toFixed(1)} MB). 그림을 줄이거나 빼고 다시 저장하세요.` });
    }
    try {
        const current = readQuickNote();
        if (current.revision !== revision) {
            return res.status(409).json({ success: false, error: '다른 창에서 노트가 변경되었습니다. 작성 내용을 복사한 후 새로고침하세요.' });
        }
        if (delta !== null && (!Array.isArray(delta?.ops) || delta.ops.some(op =>
            typeof op?.insert !== 'string' && !(op?.insert && Object.keys(op.insert).length === 1 &&
                typeof op.insert.image === 'string' && /^(https?:\/\/|data:image\/(png|jpeg|gif|webp);base64,)/i.test(op.insert.image))))) {
            return res.status(400).json({ success: false, error: '올바른 노트 서식이 필요합니다.' });
        }
        const note = { text, delta, revision: current.revision + 1, updatedAt: Date.now() };
        writeJsonAtomically(QUICK_NOTE_FILE, note);
        res.json({ success: true, ...note, limitBytes: QUICK_NOTE_LIMIT_BYTES });
    } catch { res.status(500).json({ success: false, error: '노트를 서버에 저장하지 못했습니다.' }); }
});
const BACKUP_NAME_PATTERN = /^(user_settings_manualsaved|user_settings_autosaved|manualsaved_user_settings|autosaved_user_settings|full_backup)_\d{8}_\d{6}_\d{3}\.json$/;

function getBackupPath(filename) {
    if (typeof filename !== 'string' || (!['user_settings_autosaved.json', 'autosaved_user_settings.json'].includes(filename) && !BACKUP_NAME_PATTERN.test(filename))) return null;
    const resolved = path.resolve(__dirname, filename);
    return path.dirname(resolved) === path.resolve(__dirname) ? resolved : null;
}

app.get('/api/settings/backups', (req, res) => {
    try {
        const files = fs.readdirSync(__dirname)
            .filter(filename => ['user_settings_autosaved.json', 'autosaved_user_settings.json'].includes(filename) || BACKUP_NAME_PATTERN.test(filename))
            .map(filename => {
                const stat = fs.statSync(path.join(__dirname, filename));
                return { filename, bytes: stat.size, updatedAt: stat.mtimeMs };
            })
            .sort((a, b) => b.updatedAt - a.updatedAt);
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, files });
    } catch (error) {
        res.status(500).json({ success: false, error: '백업 목록을 불러오지 못했습니다.' });
    }
});

app.get('/api/settings/backups/:filename', (req, res) => {
    const backupPath = getBackupPath(req.params.filename);
    if (!backupPath || !fs.existsSync(backupPath)) {
        return res.status(404).json({ success: false, error: '백업 파일을 찾을 수 없습니다.' });
    }
    try {
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, filename: req.params.filename, content: fs.readFileSync(backupPath, 'utf8') });
    } catch (error) {
        res.status(500).json({ success: false, error: '백업 파일을 읽지 못했습니다.' });
    }
});

app.delete('/api/settings/backups/:filename', (req, res) => {
    if (['user_settings_autosaved.json', 'autosaved_user_settings.json'].includes(req.params.filename)) {
        return res.status(403).json({ success: false, error: '자동 저장 설정 파일은 삭제할 수 없습니다.' });
    }
    const backupPath = getBackupPath(req.params.filename);
    if (!backupPath) return res.status(400).json({ success: false, error: '허용되지 않은 백업 파일명입니다.' });
    try {
        fs.unlinkSync(backupPath);
        res.json({ success: true, filename: req.params.filename });
    } catch (error) {
        res.status(error.code === 'ENOENT' ? 404 : 500).json({
            success: false,
            error: error.code === 'ENOENT' ? '백업 파일을 찾을 수 없습니다.' : '백업 파일을 삭제하지 못했습니다.'
        });
    }
});

app.post('/api/settings/backups', (req, res) => {
    try {
        const { json } = req.body || {};
        if (typeof json !== 'string') {
            return res.status(400).json({ success: false, error: '전체 설정 JSON 백업 내용이 필요합니다.' });
        }
        const fullState = JSON.parse(json);
        if (!fullState || !Array.isArray(fullState.tabs) || !fullState.contents || typeof fullState.contents !== 'object') {
            return res.status(400).json({ success: false, error: '올바른 전체 설정 JSON 백업이 아닙니다.' });
        }
        // 전용 API가 설정 파일에 따로 저장하는 항목(정렬 · 테마 · 멀티 트래킹)도 같이 백업한다(2026-12-22). 화면이 보낸 값보다 서버 값이 최신이다.
        try {
            const current = readSettingsFile();
            for (const key of SETTINGS_SERVER_KEYS) if (Object.prototype.hasOwnProperty.call(current, key)) fullState[key] = current[key];
        } catch (error) { console.error('❌ 백업에 서버 설정 항목을 넣지 못했습니다:', error.message); }
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/(\d{8})(\d{6})\.(\d{3})Z$/, '$1_$2_$3');
        const jsonFilename = `user_settings_manualsaved_${stamp}.json`;
        const jsonPath = getBackupPath(jsonFilename);
        fs.writeFileSync(jsonPath, JSON.stringify(fullState, null, 2), { encoding: 'utf8', flag: 'wx' });
        res.json({ success: true, filename: jsonFilename });
    } catch (error) {
        console.error('❌ 백업 파일 저장 에러:', error.message);
        res.status(500).json({ success: false, error: '프로젝트 폴더에 백업 파일을 저장하지 못했습니다.' });
    }
});

function writeJsonAtomically(filePath, value) {
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), 'utf8');
        fs.renameSync(tempPath, filePath);
    } catch (error) {
        try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { /* best effort cleanup */ }
        throw error;
    }
}

// 순위표 정렬 저장(2026-12-22): 표마다 {key(머리글 글자), direction(-1 내림 · 1 오름)}. 기억할 설정은 새 파일을 만들지 않고
// 사용자 설정 파일(SETTINGS_FILE)의 tableSort 키에 둔다(AGENTS.md). /api/settings의 일반 저장이 지우지 않게 보호 키 목록에도 넣었다.
// 설정 파일에 전용 API가 따로 저장하는 키(화면의 일반 저장이 지우지 않고, 전체 설정 백업에는 서버 값을 넣는다).
const SETTINGS_SERVER_KEYS = ['multiTracking', 'tableSort', 'stockThemes', 'tableWidths'];
const TABLE_SORT_IDS = ['transactionTable', 'stockTable', 'efriendStockTable', 'watchlistTable'];
function readSettingsFile() {
    try { const value = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
// 표 열 너비(2026-12-23): 순위 표 3개의 열 너비(%)를 설정 파일의 tableWidths 키에 둔다.
const cleanTableWidths = widths => (Array.isArray(widths) && widths.length >= 2 && widths.length <= 20 && widths.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 3 && v <= 100) && Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 1) ? widths.map(v => Math.round(v * 100) / 100) : null;
app.get('/api/table-widths', (req, res) => {
    try { const map = readSettingsFile().tableWidths; res.set('Cache-Control', 'no-store').json({ success: true, data: map && typeof map === 'object' && !Array.isArray(map) ? map : {} }); }
    catch { res.status(500).json({ success: false, error: '열 너비를 불러오지 못했습니다.' }); }
});
app.put('/api/table-widths', (req, res) => {
    const { id, widths } = req.body || {};
    if (!TABLE_SORT_IDS.includes(id)) return res.status(400).json({ success: false, error: '알 수 없는 표입니다.' });
    const clean = widths === null ? null : cleanTableWidths(widths);
    if (widths !== null && !clean) return res.status(400).json({ success: false, error: '열 너비 값이 올바르지 않습니다.' });
    try {
        const settings = readSettingsFile(), all = { ...(settings.tableWidths && typeof settings.tableWidths === 'object' && !Array.isArray(settings.tableWidths) ? settings.tableWidths : {}) };
        if (clean === null) delete all[id]; else all[id] = clean;
        writeJsonAtomically(SETTINGS_FILE, { ...settings, tableWidths: all });
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: '열 너비를 저장하지 못했습니다.' });
    }
});
app.get('/api/table-sort', (req, res) => {
    try { const map = readSettingsFile().tableSort; res.set('Cache-Control', 'no-store').json({ success: true, data: map && typeof map === 'object' && !Array.isArray(map) ? map : {} }); }
    catch { res.status(500).json({ success: false, error: '정렬을 불러오지 못했습니다.' }); }
});
app.put('/api/table-sort', (req, res) => {
    const { id, state } = req.body || {};
    if (!TABLE_SORT_IDS.includes(id)) return res.status(400).json({ success: false, error: '알 수 없는 표입니다.' });
    if (state !== null && !(state && typeof state.key === 'string' && state.key.length > 0 && state.key.length <= 40 && (state.direction === 1 || state.direction === -1))) {
        return res.status(400).json({ success: false, error: '정렬 값이 올바르지 않습니다.' });
    }
    try {
        const settings = readSettingsFile(), all = { ...(settings.tableSort && typeof settings.tableSort === 'object' && !Array.isArray(settings.tableSort) ? settings.tableSort : {}) };
        if (state === null) delete all[id]; else all[id] = { key: state.key, direction: state.direction };
        writeJsonAtomically(SETTINGS_FILE, { ...settings, tableSort: all });
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: '정렬을 저장하지 못했습니다.' });
    }
});

// 종목 테마(2026-12-22): 순위 표 3개와 수급 종목 추가 창이 같은 값을 읽고 쓴다. 저장소는 stock-themes.js.
// 전체 설정 백업을 복원할 때 정렬 · 테마도 백업의 값으로 바꾼다(백업에 없는 항목은 그대로 둔다).
app.post('/api/settings/restore-server-keys', (req, res) => {
    try {
        const { tableSort, stockThemes: themes, tableWidths } = req.body || {};
        const result = {};
        if (tableSort !== undefined) {
            const clean = {};
            for (const id of TABLE_SORT_IDS) { const state = tableSort?.[id]; if (state && typeof state.key === 'string' && state.key.length <= 40 && (state.direction === 1 || state.direction === -1)) clean[id] = { key: state.key, direction: state.direction }; }
            writeJsonAtomically(SETTINGS_FILE, { ...readSettingsFile(), tableSort: clean });
            result.tableSort = clean;
        }
        if (tableWidths !== undefined) {
            const clean = {};
            for (const id of TABLE_SORT_IDS) { const value = cleanTableWidths(tableWidths?.[id]); if (value) clean[id] = value; }
            writeJsonAtomically(SETTINGS_FILE, { ...readSettingsFile(), tableWidths: clean });
            result.tableWidths = clean;
        }
        if (themes !== undefined) result.themeCount = stockThemes.replaceAll(themes);
        res.json({ success: true, ...result });
    } catch (error) {
        res.status(500).json({ success: false, error: '정렬 · 테마를 복원하지 못했습니다.' });
    }
});
app.get('/api/stock-themes', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ success: true, data: stockThemes.all() });
});
// 메인창 '테마' 편집 창용(2026-12-24): 테마가 저장된 모든 종목을 이름과 함께 준다(이름은 받아 둔 종목 목록에서만 찾고 증권사는 부르지 않는다).
app.get('/api/stock-themes/list', (req, res) => {
    const map = stockThemes.all(), codes = Object.keys(map);
    let names = {};
    try { names = concentrationChartService.namesOf(codes); } catch { /* 이름을 못 찾으면 코드만 보인다 */ }
    res.set('Cache-Control', 'no-store').json({ success: true, items: codes.map(code => ({ code, name: names[code] || '', theme: map[code] })) });
});
app.put('/api/stock-themes', (req, res) => {
    const { code, theme } = req.body || {};
    if (typeof code !== 'string' || typeof theme !== 'string') return res.status(400).json({ success: false, error: '종목코드와 테마가 필요합니다.' });
    try {
        stockThemes.set({ [code]: theme });
        res.json({ success: true, theme: stockThemes.get(code) });
    } catch (error) {
        res.status(error.status || 500).json({ success: false, error: error.status ? error.message : '테마를 저장하지 못했습니다.' });
    }
});
// 테마 색(2026-12-29): 순위 표의 테마 칸 배경이 멀티 트래킹 · 멀티 차트의 테마 테두리와 같은 색을 쓰게, 같은 저장값(설정 파일 multiTracking['theme-colors'], { 테마: 색 번호 })을 읽고 새 테마만 더한다.
// 이미 있는 테마의 색은 바꾸지 않는다(색 바꿈은 멀티 트래킹 창이 이웃 색을 맞추며 한다).
const themeColorsRead = () => { try { const value = JSON.parse(readSettingsFile()?.multiTracking?.['theme-colors'] || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };
app.get('/api/theme-colors', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ success: true, colors: themeColorsRead() });
});
app.put('/api/theme-colors', (req, res) => {
    const input = req.body?.colors;
    const entries = input && typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : [];
    if (!entries.length || entries.length > 200 || entries.some(([theme, index]) => !theme || theme.length > 40 || !Number.isInteger(index) || index < 0 || index > 11))
        return res.status(400).json({ success: false, error: '테마 색 값이 올바르지 않습니다.' });
    try {
        const settings = readSettingsFile();
        if (!settings || !Object.keys(settings).length) return res.status(409).json({ success: false, error: '설정 파일이 아직 없어 저장하지 못했습니다.' });
        const colors = themeColorsRead();
        let added = 0;
        for (const [theme, index] of entries) if (colors[theme] == null && Object.keys(colors).length < 500) { colors[theme] = index; added++; }
        if (added) writeJsonAtomically(SETTINGS_FILE, { ...settings, multiTracking: { ...(settings.multiTracking || {}), 'theme-colors': JSON.stringify(colors) } });
        res.set('Cache-Control', 'no-store').json({ success: true, colors });
    } catch (error) {
        res.status(500).json({ success: false, error: '테마 색을 저장하지 못했습니다.' });
    }
});

app.get('/api/settings', (req, res) => {
    console.log("📥 GET /api/settings 요청됨");
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        if (fs.existsSync(SETTINGS_FILE)) {
            const data = fs.readFileSync(SETTINGS_FILE, 'utf8');
            res.json({ success: true, data: JSON.parse(data) });
            console.log("✅ 설정 불러오기 성공");
        } else {
            res.json({ success: true, data: null });
            console.log("ℹ️ 설정 파일 없음");
        }
    } catch (error) {
        console.error("❌ 설정 불러오기 에러:", error.message);
        res.status(500).json({ error: "설정을 불러오는데 실패했습니다." });
    }
});

app.post('/api/settings', (req, res) => {
    console.log(`📤 POST /api/settings 요청됨 (Body Size: ${JSON.stringify(req.body).length})`);
    try {
        const settings = { ...(req.body || {}) };
        let savedSettings = null;
        if (fs.existsSync(SETTINGS_FILE)) {
            savedSettings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        }

        // Routine settings saves must never replace the last explicitly saved memo.
        // multiTracking(2026-12-09)은 멀티 트래킹 창만 바꾼다. 메인 화면의 저장이 지우지 않게 같이 지킨다.
        for (const key of ['memoHtml', 'memoDelta', 'memoUpdatedAt', 'multiTracking', 'tableSort', 'stockThemes', 'tableWidths']) { // SETTINGS_SERVER_KEYS와 같은 키(이 줄은 시험이 따로 잘라 쓰므로 직접 적는다)
            if (savedSettings && Object.prototype.hasOwnProperty.call(savedSettings, key)) {
                settings[key] = savedSettings[key];
            } else {
                delete settings[key];
            }
        }
        writeJsonAtomically(SETTINGS_FILE, settings);
        res.json({ success: true });
        console.log("✅ 설정 저장 완료");
    } catch (error) {
        console.error("❌ 설정 저장 에러:", error.message);
        res.status(500).json({ error: "설정을 저장하는데 실패했습니다." });
    }
});

app.post('/api/settings/memo', (req, res) => {
    try {
        const { memoHtml, memoDelta, memoUpdatedAt, initialSettings } = req.body || {};
        if (typeof memoHtml !== 'string' || (memoDelta !== null && typeof memoDelta !== 'object')) {
            return res.status(400).json({ success: false, error: 'memoHtml 문자열과 memoDelta 객체가 필요합니다.' });
        }

        let settings = null;
        if (fs.existsSync(SETTINGS_FILE)) {
            settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        } else if (initialSettings && typeof initialSettings === 'object' && !Array.isArray(initialSettings)) {
            // Seed the first server snapshot so the memo is available on other devices too.
            settings = { ...initialSettings };
        } else {
            settings = {};
        }

        // Keep the last non-empty memo that was replaced so an accidental blank save is recoverable.
        const hasPreviousMemo = typeof settings.memoHtml === 'string' && settings.memoHtml.length > 0;
        const memoChanged = settings.memoHtml !== memoHtml || JSON.stringify(settings.memoDelta ?? null) !== JSON.stringify(memoDelta ?? null);
        if (hasPreviousMemo && memoChanged) {
            writeJsonAtomically(MEMO_BACKUP_FILE, {
                memoHtml: settings.memoHtml,
                memoDelta: settings.memoDelta ?? null,
                memoUpdatedAt: settings.memoUpdatedAt ?? settings.updatedAt ?? null,
                backedUpAt: Date.now()
            });
        }

        settings.memoHtml = memoHtml;
        settings.memoDelta = memoDelta;
        settings.memoUpdatedAt = Number.isFinite(Number(memoUpdatedAt)) ? Number(memoUpdatedAt) : Date.now();
        writeJsonAtomically(SETTINGS_FILE, settings);
        console.log('✅ 메모 서버 저장 완료');
        res.json({ success: true });
    } catch (error) {
        console.error('❌ 메모 서버 저장 에러:', error.message);
        res.status(500).json({ success: false, error: '메모를 서버에 저장하지 못했습니다.' });
    }
});

/**
 * ECOS (한국은행 경제통계시스템) API 프록시
 */
app.get('/api/ecos', async (req, res) => {
    const table = String(req.query.table || '817Y002'); // 기본값: 817Y002 (일일 금리)
    const item = String(req.query.item || '');
    const start = String(req.query.start || ''), end = String(req.query.end || '');
    const force = req.query.force_refresh === 'true' || req.query.force_refresh === '1';
    if (!item || !/^\d{8}$/.test(start) || !/^\d{8}$/.test(end) ||!/^[A-Za-z0-9]+$/.test(table + item)) {
        return res.status(400).json({ success: false, error: 'item, start, end 파라미터가 필요합니다.' });
    }
    const iso = day => day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
    try {
        // cycle=M: 월별 계열(start · end는 그대로 YYYYMMDD로 받는다)
        const result = await macroSeries.get('ecos', { table, item, start: iso(start), ...(req.query.cycle === 'M' ? { cycle: 'M' } : {}) }, { force });
        const from = iso(start), to = iso(end);
        // Same row shape as the ECOS API (TIME YYYYMMDD, DATA_VALUE) so the screen code is unchanged.
        const rows = result.rows.filter(row => row.date >= from && row.date <= to)
            .map(row => ({ TIME: row.date.replaceAll('-', ''), DATA_VALUE: String(row.value) }));
        if (!rows.length) return res.json({ success: false, error: '해당하는 데이터가 없습니다.', code: 'INFO-200' });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, data: rows, cacheStatus: result.status, fetchedAt: result.fetchedAt, historyAt: result.historyAt });
    } catch (error) {
        if (error.pending) return res.status(202).json({ success: false, pending: true, error: error.message });
        console.error('[ECOS] ❌ ' + table + '/' + item + ': ' + error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 2. 그 다음 정적 파일 서빙
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => res.status(404).json({ error: 'API 경로가 없습니다. 서버 업데이트·재시작을 확인하세요.' }));

// 없는 파일 주소(.env, .git/config, wp-config.php.bak, ~/.aws/credentials 같은 확장자 · 숨김 경로)는 메인 화면 대신 404로 답한다.
// 메인 화면을 200으로 돌려주면 취약점 스캐너가 파일이 있다고 착각해 계속 찌른다(2026-11-29 오라클 로그). 확장자 없는 주소만 메인 화면.
app.get('*', (req, res) => {
    if (/(^|\/)\.|\.[A-Za-z0-9]+$/.test(req.path)) return res.status(404).type('text/plain').send('Not Found');
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 본문 해석 실패(지원하지 않는 압축 br, 깨진 JSON, 너무 큰 본문 등 4xx)는 긴 오류 내용 대신 한 줄만 남긴다.
// 2026-11-29 스캐너가 /webhook에 brotli 본문을 보내 Express 기본 처리기가 오류 로그에 전체 내용을 찍었다.
app.use((err, req, res, next) => {
    const status = Number(err?.status || err?.statusCode);
    if (!err?.type || !(status >= 400 && status < 500)) return next(err);
    console.warn(`[요청 거절] ${status} ${req.method} ${req.path}: ${err.type}`);
    if (res.headersSent) return next(err);
    res.status(status).json({ success: false, error: '요청 본문을 읽을 수 없습니다.' });
});

// 기본 앱키 키움 토큰(2026-11-22부터 kiwoom-key-token.js 하나로 관리).
//  - 파일(data/kiwoom-token/token.json)에 남겨 재시작 때 다시 받지 않고, 로컬 스크립트(dev/breadth-backfill.cjs 등)도 같은 파일을 읽는다.
//  - 새 토큰은 한 번에 하나만 받는다. 2026-11-22 오라클에서 만료 5분 전에 여러 요청이 동시에 7개를 받았고, 키움은 마지막 것만
//    유효하게 두어 서버가 쥔 토큰이 8005(Token이 유효하지 않습니다)로 거부돼 키움 화면(순위 표 · 쏠림율 · 종목 캔들)이 모두 실패했다.
//  - 키움이 토큰을 거부(8005)하면 키움 관문이 알려 주고(onTokenRejected) 그 토큰만 버린 뒤 다음 호출에서 새로 받는다.
// 함수 선언(호이스팅)과 함수 속성에 두어, 모듈을 읽는 도중 불려도 초기화 순서 문제가 없다.
function mainKiwoomToken() {
    return mainKiwoomToken.instance ||= require('./kiwoom-key-token').createKiwoomKeyToken({
        appKey: (process.env.KIWOOM_APPKEY || '').trim(), secretKey: (process.env.KIWOOM_SECRETKEY || '').trim(),
        file: path.join(__dirname, 'data', 'kiwoom-token', 'token.json'), http: axios, log: fileLog });
}
function rejectMainKiwoomToken(token) { mainKiwoomToken().reject(token); }

/**
 * Access Token 발급 함수 (캐싱 포함). 기본 앱키(KIWOOM_APPKEY)만 쓴다.
 */
async function getAccessToken() {
    return mainKiwoomToken().get();
}

// eFriend 토큰 캐싱을 위한 전역 변수
// 한투 토큰은 앱키(계좌)마다 따로다(2026-12-07: 종목수급 전용 계좌 추가). 앱키별로 { token, expires, issuedAt, request, fileRead }를 둔다.
// KIS token on disk (data/kis-token/token-<소유자>.json): a restart reuses it instead of issuing again (KIS limits reissuing).
// Tied to the domain and app key; read once per key at startup so a token rejected later is never read back.
// 기존 계좌(_98)는 예전 token.json을 그대로 쓰고, 다른 계좌는 소유자가 맞을 때만 그 파일을 읽는다.
const kisTokenDirectory = path.join(__dirname, 'data', 'kis-token');
const kisLegacyTokenFile = path.join(kisTokenDirectory, 'token.json');
const kisTokenOwner = (domain, appKey) => crypto.createHash('sha256').update(String(domain) + '|' + String(appKey)).digest('hex').slice(0, 16);
// 기존 계좌(_98)는 예전과 같은 token.json에 저장한다(예약 작업 · dev 스크립트가 서버와 같은 파일을 읽는다). 다른 계좌는 token-<소유자>.json.
// (시험에서 이 구간만 떼어 돌릴 때는 kisAccounts가 없어 모두 소유자별 파일이다.)
const kisMainAppKey = () => typeof kisAccounts === 'undefined' ? '' : kisAccounts.mainAccount(process.env).appKey;
const kisTokenFile = (domain, appKey) => appKey && appKey === kisMainAppKey() ? kisLegacyTokenFile : path.join(kisTokenDirectory, 'token-' + kisTokenOwner(domain, appKey) + '.json');
const kisTokens = new Map();
function kisTokenEntry(domain, appKey) {
    const key = String(appKey);
    if (!kisTokens.has(key)) kisTokens.set(key, { domain, token: null, expires: 0, issuedAt: 0, request: null, fileRead: false });
    return kisTokens.get(key);
}
// KIS rejected the cached token (EGW00121 invalid, EGW00123 expired): drop it so the next call issues a new one.
// A token issued within the last minute is kept, so two servers sharing the app key cannot loop.
// appKey를 주면 그 계좌 토큰만, 안 주면 모두 대상이다.
function invalidateKisToken(appKey) {
    let dropped = false;
    for (const [key, entry] of kisTokens) {
        if (appKey && String(appKey) !== key) continue;
        if (!entry.token || Date.now() - entry.issuedAt < 60000) continue;
        for (const file of [kisTokenFile(entry.domain, key), kisLegacyTokenFile]) {
            try { if (JSON.parse(fs.readFileSync(file, 'utf8')).token === entry.token) fs.rmSync(file, { force: true }); } catch {}
        }
        entry.token = null; entry.expires = 0; dropped = true;
    }
    return dropped;
}
function getEfriendAccessToken(domain, appKey, secretKey) {
    const entry = kisTokenEntry(domain, appKey);
    if (entry.token && Date.now() < entry.expires - 300000) return Promise.resolve(entry.token);
    if (!entry.fileRead) {
        entry.fileRead = true;
        for (const file of [kisTokenFile(domain, appKey), kisLegacyTokenFile]) {
            try {
                const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (saved.owner === kisTokenOwner(domain, appKey) && typeof saved.token === 'string' && saved.token && saved.expires > Date.now() + 300000) {
                    entry.token = saved.token; entry.expires = saved.expires; entry.issuedAt = Number(saved.issuedAt) || 0;
                    return Promise.resolve(entry.token);
                }
            } catch {}
        }
    }
    // Background collectors and browser queries may authenticate at the same startup instant.
    if (!entry.request) entry.request = requestEfriendAccessToken(domain, appKey, secretKey, entry)
        .finally(() => { entry.request = null; });
    return entry.request;
}

/**
 * 한국투자증권(eFriend) Access Token 발급
 */
async function requestEfriendAccessToken(domain, appKey, secretKey, entry) {
    if (entry.token && Date.now() < (entry.expires - 300000)) {
        return entry.token;
    }

    fileLog("eFriend 새로운 Access Token 발급 시도...");
    try {
        const response = await axios.post(
            `${domain}/oauth2/tokenP`,
            {
                grant_type: "client_credentials",
                appkey: appKey,
                appsecret: secretKey,
            },
            {
                headers: {
                    "Content-Type": "application/json; charset=UTF-8"
                },
                timeout: 5000
            }
        );

        const token = response.data.access_token;
        if (token) {
            const expiresIn = response.data.expires_in || 86400; // 초 단위
            entry.token = token;
            entry.expires = Date.now() + (expiresIn * 1000);
            entry.issuedAt = Date.now();
            try {
                const file = kisTokenFile(domain, appKey);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file + '.tmp', JSON.stringify({ owner: kisTokenOwner(domain, appKey), token, expires: entry.expires, issuedAt: entry.issuedAt }), { mode: 0o600 });
                fs.renameSync(file + '.tmp', file);
            } catch {}
            fileLog(`eFriend 토큰 발급 완료`);
            return token;
        } else {
            const bodyStr = JSON.stringify(response.data);
            throw new Error(`한국투자증권 토큰 발급 실패: 응답에 access_token 필드가 없습니다. Body: ${bodyStr}`);
        }
    } catch (error) {
        const errorData = error.response?.data;
        console.error("한국투자증권 토큰 발급 에러:", errorData || error.message);
        throw error;
    }
}

app.listen(PORT, async () => {
    breakoutChart.candle(); // 분봉 크기(멀티 차트와 전고 돌파 표가 공유)를 설정 파일에서 미리 읽어 둔다(표 조회가 먼저 와도 저장된 값을 쓰게)
    fileLog(brokerCalls.startupLine());
    for (const line of kisAccounts.accountLines(process.env)) fileLog(line);
    tradingSession.start();await tradingSession.refresh();
    // VI 모니터 · 장운영 알림: 켜진 서버(기본 오라클)만 연결한다. 시작할 때 어느 쪽인지 server_debug에 남긴다.
    for (const line of viAlertsStartupLines()) fileLog(line);
    // 정기 수집(주기 조회 · 상시 웹소켓)은 증권사 호출이 모두 허용된 서버(BROKER_CALLS=on, 오라클 기본값)에서만 시작한다.
    const collects = brokerCalls.collects();
    if (collects) {
    if (alertsRealtime()) marketAlertService.start();
    if (viRealtime()) { viMonitorService.start(); lsFuturesEvents.start(); }
    // 소스는 한 곳(2026-11-22): 화면이 읽지 않는 비교 수집(키움 종목 분봉 ka10060·ka90008, LS 종목 t1717·t1637 → ls-supply,
    // LS 시장 분봉 → ls-market-supply/raw, 한투 거래대금 H0UPCNT0 → kis-turnover, 한투 업종 분봉 → kis-concentration)은 없앴다.
    // ALT_SUPPLY_COLLECTION 스위치와 그 서비스 코드(LS 종목 수급 · 한투 거래대금 · 한투 업종 분봉 · /api/ls-supply · /api/kis-turnover ·
    // /api/kis-concentration-chart)도 없앴다(2026-11-22).
    kisStockSupplyService.start();
    lsTurnoverData.start();
    marketSupplyService.start();
    lsFuturesTestService.start();
    kiwoomMarketSupplyService.start();
    lsStockFuturesService.start();
    breadthService.start();
    backgroundRefreshService.start();
    concentrationChartService.startStockDirectorySchedule();
    // 이미 등록된 종목의 시장 구분(K · Q) 빈칸을 저장된 종목 목록으로 채운다(증권사 호출 없음, 2026-12-10). 목록 갱신이 끝난 뒤에도 한 번 더 한다.
    const fillSupplyMarkets = () => { try { supplyService.fillMarkets(codes => concentrationChartService.marketsOf(codes)); } catch (error) { console.warn('[SupplyMarket]', error.message); } };
    fillSupplyMarkets();
    setTimeout(fillSupplyMarkets, 60000).unref();
    lsHistoryPrefetch.start();
    // 등록 종목(최대 80)의 쏠림율 원본 1분봉(새벽) · 체결강도 분봉(밤)을 화면을 열지 않아도 저장한다(supply-collect.js).
    // 장중에는 등록 종목의 체결강도를 ka10095 한 번으로 매분 받는다(strength-service.js tick).
    setInterval(() => void strengthService.tick(() => supplyService.store.config().stocks.map(stock => stock.code)), 2000).unref();
    const supplyCollector = require('./supply-collect').createSupplyCollector({ stocks: () => supplyService.store.config().stocks,
        strength: strengthService, candles: (code, day) => concentrationChartService.collectMinuteDay(code, day),
        // 일봉(멀티 트래킹 이평선): 공용 일봉 저장소(kiwoom-daily-store)에 직전 거래일까지 있으면 부르지 않는다. 없을 때만 한 번 받고
        // (등록 1분 안 · 배포 직후 · 새 거래일이 된 밤 00:10 뒤), 부를 때는 다른 조회와 겹치지 않게 종목 사이를 3초 띄운다.
        daily: async (code, day) => {
            if (kiwoomDailyStore.covers(`${code}_AL`, day)) return 'skip';
            await new Promise(resolve => setTimeout(resolve, 3000));
            await dayMaService.query({ target: `stock:${code}`, from: day, to: day });
            return kiwoomDailyStore.covers(`${code}_AL`, day) ? 'saved' : 'none';
        },
        openDate: day => tradingSession.openDate(day), log: message => fileLog(message) });
    const collectSupplyFiles = () => supplyCollector.tick().catch(error => fileLog('[등록 종목 수집] 실패: ' + error.message));
    collectSupplyFiles(); setInterval(collectSupplyFiles, 60000).unref();
    // 거래대금 돌파용 앞선 날의 분봉 최고 거래대금: 장이 끝난 뒤(20:10~) 표에 보인 종목의 20거래일치를 1분봉에서 채운다(amount-max-collect.js).
    const amountMaxCollector = require('./amount-max-collect').createAmountMaxCollector({ minutes: watchlistMinutes, fetchRows: async (code, day) => concentrationChartService.storedMinuteRows(code, day) || lsTurnoverData.minuteRows(code, day), // 저장된 1분봉이 있으면 호출 없이, 없으면 키움 대신 LS(t8452)에서(2026-12-29 키움 429 때문)
       
        openDate: day => tradingSession.openDate(day), busy: () => supplyCollector.busy(), log: message => fileLog(message) });
    amountMaxCollectorRef = amountMaxCollector;
    const collectAmountMax = () => amountMaxCollector.tick().catch(error => fileLog('[거래대금 최고값 수집] 실패: ' + error.message));
    collectAmountMax(); setInterval(collectAmountMax, 60000).unref();
    // 표를 조회하지 않는 동안에도 분 기록을 이어 간다(2026-12-29, watchlist-minute-recorder.js): 그날 표에서 본 종목 + 멀티 차트에 직접 넣은 종목을 장중 1분마다 ka10095 한 번(100종목까지)으로 받는다.
    const minuteRecorder = require('./watchlist-minute-recorder').createMinuteRecorder({ minutes: watchlistMinutes, openDate: day => tradingSession.openDate(day), log: message => fileLog(message),
        extraCodes: () => breakoutState.manual.map(item => item.code),
        skipCodes: () => supplyService.store.config().stocks.map(stock => stock.code), // 등록 종목은 체결강도 수집이 매분 받아 넘겨 준다(recordTableQuotes)
        hiddenCodes: () => { const value = readSettingsFile()?.watchlistCustom?.hidden; return Array.isArray(value) ? value : []; },
        fetchQuotes: async codes => {
            const token = await getAccessToken((process.env.KIWOOM_APPKEY || '').trim(), (process.env.KIWOOM_SECRETKEY || '').trim());
            const response = await axios.post('https://api.kiwoom.com/api/dostk/stkinfo', { stk_cd: codes.map(code => `${code}_AL`).join('|') },
                { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'api-id': 'ka10095' }, timeout: 7000 });
            const price = value => Math.abs(Number(String(value ?? '').replace(/[,+\s]/g, ''))) || 0;
            return (response.data?.atn_stk_infr || []).map(item => ({ code: String(item.stk_cd || '').replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, ''), cur: price(item.cur_prc), high: price(item.high_pric), low: price(item.low_pric),
                vol: item.trde_qty == null ? null : price(item.trde_qty), amount: item.trde_prica == null ? null : price(item.trde_prica), dt: String(item.dt || ''),
                power: item.cntr_str == null || item.cntr_str === '' ? null : Number(String(item.cntr_str).replace(/[+,\s]/g, '')) }));
        } });
    const recordMinutes = () => minuteRecorder.tick();
    setTimeout(() => { recordMinutes(); setInterval(recordMinutes, 60000).unref(); }, (52000 - (Date.now() % 60000) + 60000) % 60000).unref(); // 분 끝 무렵(52초): 체결강도 수집과 같은 때
    }
    // Keep the daily archive current even when no chart is open.
    const refreshVolatilityArchive = () => Promise.allSettled([volatilityService.query('all'), sentimentService.query('all')]).then(results => results.forEach(result => { if (result.status === 'rejected') console.warn('[Risk] Archive refresh failed:', result.reason.message); }));
    refreshVolatilityArchive();
    setInterval(refreshVolatilityArchive, 60 * 60 * 1000).unref();
    // 종목수급 · 종목선물수급 · 쏠림율 원본(키움 분봉 · LS 거래대금) · 체결강도 순환 정리(2026-12-07, supply-prune.js, 2027-01-01부터 7거래일 → 1년): 파일을 지우는 일이라 ERASE_DATA_AFTER_7DAYS=on인 서버에서만 한다(기본 꺼짐).
    // 07:00 뒤 하루 한 번, 오늘 포함 250거래일 밖의 분 파일을 지운다(계속 저장 종목 제외). 지운 뒤에는 차트 변경 번호를 바로 갱신한다.
    if (/^(on|true|1)$/i.test(String(process.env.ERASE_DATA_AFTER_7DAYS || '').trim())) {
        const { pruneSupplyFiles, createSupplyPruner } = require('./supply-prune');
        const pruneCheck = createSupplyPruner({ markerFile: path.join(__dirname, 'data', 'supply', 'prune-marker.json'), log: message => fileLog(message), run: () => {
            const config = supplyService.store.config();
            const result = pruneSupplyFiles({ dataDirectory: path.join(__dirname, 'data'), stocks: [...config.stocks, ...config.archive],
                openDate: day => tradingSession.openDate(day), log: message => fileLog(message) });
            if (result.removed.length) try { chartRevisions.forget(result.removed.filter(file => /^(kiwoom-minute|ls-turnover)\//.test(file))); chartRevisions.check(); } catch {}
            return result;
        } });
        pruneCheck(); setInterval(pruneCheck, 60000).unref();
    }
    console.log("\n" + "=".repeat(50));
    console.log(`🚀 서버 구동 완료! (VERSION: SET EXTREMES)`);
    console.log(`링크: http://localhost:${PORT}`);
    console.log(`서버 시작 시간: ${SERVER_START_TIME}`);
    console.log("=".repeat(50) + "\n");

    // 로그 버퍼링 방지를 위한 주기적 점검 (옵션)
    setInterval(() => {
        // keep-alive logging
        // console.log(`[Heartbeat] Server is running... ${new Date().toLocaleTimeString()}`);
    }, 60000);
});
