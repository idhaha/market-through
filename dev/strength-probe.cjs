'use strict';
// 체결강도 카드용 한국투자 API 장중 시험 (2026-12-06 작성). 조회만 하고 주문은 내지 않는다. 키움 · LS는 쓰지 않는다.
// 확인할 것
//   ① 갱신: FHKST01010300(주식현재가 체결) · FHPST01060000(당일시간대별체결) · FHKST03010800(일별 매수 · 매도 체결량)의
//      체결강도(tday_rltv)와 매수 · 매도 체결량이 장중에 호출할 때마다 바뀌는지(09:05~09:15 30초마다, 이후 5분마다).
//   ② 일봉: FHKST03010800이 오늘 행을 장중에도 주는지, 과거 며칠을 주는지, 매수체결량 ÷ 매도체결량 × 100이 tday_rltv와 맞는지.
//   ③ 분봉: FHPST01060000을 분 끝 시각(HHMM59)으로 불러 그 분의 마지막 체결 체결강도를 얻는 방식(15:35 장 마감 뒤 390분 전체),
//      그리고 한 번에 30건씩 거슬러 올라가는 방식이 하루치에 몇 번 걸리는지(10:30 · 15:00).
//   ④ 순위: volume-power(체결강도 상위) 스냅샷(09:30 · 12:00 · 15:00).
//   ⑤ 시장 구분: J(KRX) · NX(NXT) · UN(통합) 응답 비교(10:30).
// 조회는 초당 3건 이하. 토큰은 data/kis-token/token.json(서버와 같은 파일)을 쓰고 없거나 만료면 새로 발급한다.
// Usage: node dev/strength-probe.cjs run <YYYY-MM-DD> [--delete-task 작업이름]
//        node dev/strength-probe.cjs dry                 (지금 시각에 각 TR 한 번씩만: 파라미터 확인용)
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const CODES = ['005930', '086520', '004980'];          // 삼성전자(코스피 대형), 에코프로(코스닥), 성신양회(중소형)
const MAIN = CODES[0];
const kstClock = t => new Date(t + 9 * 3600000).toISOString().slice(11, 19);
const kstAt = (day, hms) => Date.parse(`${day}T${hms}+09:00`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function createProbe({ day, http, env = process.env, dir, gapMs = 340 }) {
    const domain = String(env.EFRIEND_DOMAIN || '').trim(), appkey = String(env.EFRIEND_APPKEY_98 || '').trim(), appsecret = String(env.EFRIEND_SECRETKEY_98 || '').trim();
    const tokenFile = path.join(root, 'data', 'kis-token', 'token.json');
    const owner = crypto.createHash('sha256').update(domain + '|' + appkey).digest('hex').slice(0, 16);
    let token = null, issued = false, last = 0, calls = 0, fails = 0;
    const log = msg => { const line = `${kstClock(Date.now())} ${msg}`; console.log(line); if (dir) fs.appendFileSync(path.join(dir, 'log.txt'), line + '\n'); };
    const save = rec => { if (dir) fs.appendFileSync(path.join(dir, 'raw.jsonl'), JSON.stringify({ at: kstClock(Date.now()), ...rec }) + '\n'); };
    async function issue(reason) {
        const r = await http.post(domain + '/oauth2/tokenP', { grant_type: 'client_credentials', appkey, appsecret }, { headers: { 'Content-Type': 'application/json; charset=UTF-8' }, timeout: 8000 });
        if (!r.data?.access_token) throw Error('한투 토큰 발급 응답에 access_token 없음');
        const at = Date.now(), expires = at + (Number(r.data.expires_in) || 86400) * 1000;
        token = r.data.access_token; issued = true;
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
        fs.writeFileSync(tokenFile + '.tmp', JSON.stringify({ owner, token, expires, issuedAt: at }), { mode: 0o600 }); fs.renameSync(tokenFile + '.tmp', tokenFile);
        log(`토큰 새로 발급 (${reason})`);
    }
    async function getToken() {
        if (token) return token;
        try { const s = JSON.parse(fs.readFileSync(tokenFile, 'utf8')); if (s.owner === owner && s.token && s.expires > Date.now() + 300000) return token = s.token; } catch {}
        await issue('저장된 토큰 없음 또는 만료'); return token;
    }
    async function get(p, tr, params) {
        const wait = last + gapMs - Date.now(); if (wait > 0) await sleep(wait);
        last = Date.now(); calls++;
        const call = async () => http.get(domain + p, { params, headers: { authorization: 'Bearer ' + await getToken(), appkey, appsecret, tr_id: tr, custtype: 'P' }, timeout: 8000 });
        let r;
        try { r = await call(); } catch (e) {
            const code = e.response?.data?.msg_cd;
            if (!issued && ['EGW00121', 'EGW00123'].includes(code)) { token = null; await issue('토큰 거부 ' + code); r = await call(); }
            else if (!e.response || code === 'EGW00201') { await sleep(1000); last = Date.now(); calls++; r = await call(); }
            else throw e;
        }
        return { data: r.data, headers: r.headers };
    }
    // 시험 한 건: 실패해도 멈추지 않고 기록한다. 응답 원문은 줄여서 저장한다(output2는 앞 4행 + 마지막 행 + 행 수).
    const brief = d => {
        const o = { rt_cd: d?.rt_cd, msg_cd: d?.msg_cd, msg1: d?.msg1 }, shrink = v => Array.isArray(v) ? { n: v.length, first: v.slice(0, 4), last: v.length > 4 ? v[v.length - 1] : undefined } : v;
        for (const k of ['output', 'output1', 'output2']) if (d?.[k] !== undefined) o[k] = shrink(d[k]);
        return o;
    };
    async function probe(label, p, tr, params, extra = {}) {
        try {
            const r = await get(p, tr, params);
            save({ label, tr, params, ok: String(r.data?.rt_cd) === '0', tr_cont: r.headers?.tr_cont, ...extra, res: brief(r.data) });
            return r.data;
        } catch (e) {
            fails++; save({ label, tr, params, ok: false, error: `${e.response?.status || ''} ${e.response?.data?.msg_cd || ''} ${String(e.response?.data?.msg1 || e.message).slice(0, 100)}` });
            log(`${label} 실패: ${e.response?.status || ''} ${String(e.response?.data?.msg1 || e.message).slice(0, 80)}`); return null;
        }
    }
    const P = {
        ccnl: (code, m = 'J') => probe(`ccnl ${m} ${code}`, '/uapi/domestic-stock/v1/quotations/inquire-ccnl', 'FHKST01010300', { FID_COND_MRKT_DIV_CODE: m, FID_INPUT_ISCD: code }),
        time: (code, hour, m = 'J', tag = '') => probe(`time${tag} ${m} ${code} ${hour}`, '/uapi/domestic-stock/v1/quotations/inquire-time-itemconclusion', 'FHPST01060000', { FID_COND_MRKT_DIV_CODE: m, FID_INPUT_ISCD: code, FID_INPUT_HOUR_1: hour }),
        daily: (code, from, to, period = 'D') => probe(`daily ${code} ${from}~${to}`, '/uapi/domestic-stock/v1/quotations/inquire-daily-trade-volume', 'FHKST03010800', { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code, FID_PERIOD_DIV_CODE: period, FID_INPUT_DATE_1: from, FID_INPUT_DATE_2: to }),
        rank: () => probe('volume-power', '/uapi/domestic-stock/v1/ranking/volume-power', 'FHPST01680000', { fid_cond_mrkt_div_code: 'J', fid_cond_scr_div_code: '20168', fid_input_iscd: '0000', fid_div_cls_code: '0', fid_input_price_1: '', fid_input_price_2: '', fid_vol_cnt: '', fid_trgt_cls_code: '0', fid_trgt_exls_cls_code: '0' }),
    };
    const ymd = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', '');
    const hhmmss = t => kstClock(t).replaceAll(':', '');
    // 한 번의 갱신 시험: 세 TR을 같은 시각에 이어서 부른다(같은 순간 값 비교용).
    async function round(code, tag) {
        const t = Date.now();
        await P.ccnl(code); await P.time(code, hhmmss(Date.now())); await P.daily(code, ymd(t - 40 * 86400000), ymd(t));
        void tag;
    }
    // 거슬러 올라가기: 받은 행 가운데 가장 이른 체결 시각(stck_cntg_hour)으로 다시 불러 09:00:00 이전까지 간 호출 수를 센다.
    async function walkBack(code, maxCalls = 100) {
        let hour = hhmmss(Date.now()), n = 0, rows = 0, oldest = hour;
        while (n < maxCalls) {
            const d = await P.time(code, hour, 'J', ' walk'); n++;
            const arr = Array.isArray(d?.output2) ? d.output2 : []; if (!arr.length) break;
            rows += arr.length; const o = arr.map(x => String(x.stck_cntg_hour || '')).filter(Boolean).sort()[0];
            if (!o || o >= oldest) break; oldest = o; if (o <= '090000') break;
            hour = o;
        }
        save({ label: 'walkBack 요약', code, calls: n, rows, oldest }); log(`walkBack ${code}: ${n}회 · ${rows}행 · 가장 이른 ${oldest}`);
    }
    // 분 끝 시각 방식: 분마다 HHMM59로 불러 그 분의 마지막 체결 체결강도를 얻는다. from~to는 HHMM.
    async function minuteSweep(code, from, to, m = 'J') {
        const mins = []; for (let h = +from.slice(0, 2), mi = +from.slice(2); h * 100 + mi <= +to; mi++) { if (mi === 60) { h++; mi = 0; } mins.push(String(h).padStart(2, '0') + String(mi).padStart(2, '0')); }
        const t0 = Date.now(); let ok = 0;
        for (const hm of mins) { const d = await P.time(code, hm + '59', m, ' sweep'); if (d && String(d.rt_cd) === '0') ok++; }
        save({ label: 'minuteSweep 요약', code, market: m, minutes: mins.length, ok, seconds: Math.round((Date.now() - t0) / 1000) });
        log(`minuteSweep ${code} ${m}: ${ok}/${mins.length}분 · ${Math.round((Date.now() - t0) / 1000)}초`);
    }
    async function until(hms) { const t = kstAt(day, hms); while (Date.now() < t) await sleep(Math.min(1000, t - Date.now())); }
    async function run() {
        if (!domain || !appkey || !appsecret) { log('실패: 한투 키 없음'); return; }
        log(`시작 ${day} · 종목 ${CODES.join(',')}`);
        await until('09:05:00');
        // ① 갱신 주기: 09:05~09:15 30초마다(대표 종목), 이후 5분마다(세 종목) 15:20까지.
        for (let t = kstAt(day, '09:05:00'); t <= kstAt(day, '09:15:00'); t += 30000) { await until(kstClock(t)); await round(MAIN, '30s'); }
        const done = new Set();
        for (let t = kstAt(day, '09:20:00'); t <= kstAt(day, '15:20:00'); t += 300000) {
            await until(kstClock(t)); for (const c of CODES) await round(c, '5m');
            const hm = kstClock(t).slice(0, 5);
            if (['09:30', '12:00', '15:00'].includes(hm) && !done.has(hm)) { done.add(hm); await P.rank(); }
            if (hm === '10:30') { await walkBack(MAIN); for (const m of ['NX', 'UN']) { await P.time(MAIN, hhmmss(Date.now()), m, ' market'); await P.ccnl(MAIN, m); } }
            if (hm === '15:00') await walkBack(MAIN);
        }
        // ③ 장 마감 뒤: 하루 전체 분 끝 시각 방식(대표 종목 KRX), 일별 마지막 값 · 최종 체결강도 대조.
        await until('15:36:00');
        await round(MAIN, 'close'); await P.rank();
        await minuteSweep(MAIN, '0900', '1530');
        await P.daily(MAIN, ymd(Date.now() - 400 * 86400000), ymd(Date.now()), 'D');     // 과거 얼마나 주는지(1년 요청)
        log(`끝: 호출 ${calls}건 · 실패 ${fails}건`);
    }
    async function dry() {
        log('dry: 각 TR 한 번씩'); const t = Date.now();
        const a = await P.ccnl(MAIN), b = await P.time(MAIN, '153000'), c = await P.daily(MAIN, ymd(t - 40 * 86400000), ymd(t)), d = await P.rank();
        log(`ccnl ${a?.rt_cd} · time ${b?.rt_cd} · daily ${c?.rt_cd} · rank ${d?.rt_cd} · 호출 ${calls} · 실패 ${fails}`);
    }
    return { run, dry, P, walkBack, minuteSweep };
}

module.exports = { createProbe };

if (require.main === module) {
    require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
    const [cmd, day] = process.argv.slice(2);
    const dir = path.join(root, 'outputs', 'strength-probe', cmd === 'dry' ? 'dry' : day || 'x');
    const finish = () => {
        const i = process.argv.indexOf('--delete-task'), name = i > 0 ? process.argv[i + 1] : '';
        if (/^MarketThrough-[\w-]+$/.test(name || '')) try { require('node:child_process').execFileSync('schtasks', ['/delete', '/tn', name, '/f'], { stdio: 'ignore' }); } catch {}
    };
    (async () => {
        if (!['run', 'dry'].includes(cmd) || (cmd === 'run' && !/^\d{4}-\d{2}-\d{2}$/.test(day || ''))) throw Error('사용법: node dev/strength-probe.cjs run YYYY-MM-DD | dry');
        fs.mkdirSync(dir, { recursive: true });
        const p = createProbe({ day, http: require('axios'), dir });
        if (cmd === 'dry') await p.dry(); else await p.run();
    })().catch(e => { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, 'log.txt'), `${kstClock(Date.now())} 실패: ${e.stack || e.message}\n`); console.error(e); process.exitCode = 1; }).finally(finish);
}
