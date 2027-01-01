'use strict';
// 장기(6개월) 분석 자료 수집(2027-01-01). 읽기 전용 조회이며 서버의 /tmp에서만 돈다. 서버가 쓰는 토큰 파일을 읽기만 한다(새 발급 없음).
// 메모리가 작은 서버라 종목마다 파일 하나(<코드>.json.gz)로 쓰고, 다시 돌리면 이미 받은 종목은 건너뛴다.
// 사용: node collect-long.cjs <앱 폴더> <출력 폴더> <관심그룹> <첫날> <마지막 날>
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const [app, out, group, FIRST, LAST] = process.argv.slice(2);
const readToken = () => JSON.parse(fs.readFileSync(path.join(app, 'data/kiwoom-token/token.json'), 'utf8')).token;
let token = readToken(), calls = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function post(url, api, body, next = '') {
    for (let attempt = 0; attempt < 8; attempt++) {
        await sleep(400);
        calls++;
        const res = await fetch(`https://api.kiwoom.com/api/dostk/${url}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json;charset=UTF-8', 'api-id': api, 'cont-yn': next ? 'Y' : 'N', 'next-key': next } }).catch(e => ({ status: 0, error: e }));
        if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
        if (!res.status) { await sleep(2000); continue; }
        const data = await res.json();
        const code = Number(data.return_code ?? 0), message = String(data.return_msg || '');
        if (/8005|Token|토큰/.test(message) && code !== 0) { // 서버가 토큰을 새로 받았으면 파일에서 다시 읽는다
            await sleep(30000); const fresh = readToken();
            if (fresh === token && attempt > 2) throw Object.assign(new Error('토큰 거부, 중단'), { fatal: true });
            token = fresh; continue;
        }
        if (code === 5 || /초과/.test(message)) { await sleep(2000 * (attempt + 1)); continue; }
        if (code !== 0) throw new Error(`${api} ${message}`);
        return { data, next: res.headers.get('cont-yn') === 'Y' ? res.headers.get('next-key') : '' };
    }
    throw new Error(`${api} 재시도 초과`);
}
async function pages(url, api, body, field, dateKey, limit) {
    const rows = []; let next = '';
    for (let page = 0; page < limit; page++) {
        const res = await post(url, api, body, next);
        const list = res.data[field] || [];
        for (const row of list) { const day = String(row[dateKey]).slice(0, 8); if (day >= FIRST && day <= LAST) rows.push(row); }
        const oldest = String(list.at(-1)?.[dateKey] || '').slice(0, 8);
        if (!list.length || oldest < FIRST || !res.next) break;
        next = res.next;
    }
    return rows;
}
(async () => {
    fs.mkdirSync(out, { recursive: true });
    const listed = (await post('watchlist', 'ka01301', { arn_grp_id: group })).data;
    const raw = Object.values(listed).find(Array.isArray) || [];
    const codes = [...new Set(raw.map(i => String(i.cod2 || i.stk_cd || i.code || i.arn_stk_cd || '').replace(/_(AL|NX)$/i, '').replace(/[^0-9a-zA-Z]/g, '')).filter(c => /^[0-9A-Z]{6}$/i.test(c)))];
    for (const code of (process.env.EXTRA || '').split(',').filter(Boolean)) if (!codes.includes(code)) codes.push(code); // 그룹에서 빠진 종목도 같이 받는다
    const names = {};
    for (let from = 0; from < codes.length; from += 100) {
        const res = await post('stkinfo', 'ka10095', { stk_cd: codes.slice(from, from + 100).map(c => `${c}_AL`).join('|') });
        for (const row of res.data.atn_stk_infr || []) names[String(row.stk_cd).replace(/_(AL|NX)$/i, '')] = row.stk_nm;
    }
    fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify({ group, codes, names, first: FIRST, last: LAST }));
    console.log('종목', codes.length, FIRST, '~', LAST);
    let done = 0, errors = 0;
    for (const code of codes) {
        const file = path.join(out, `${code}.json.gz`);
        done++;
        if (fs.existsSync(file)) continue;
        try {
            const stock = {
                minute: (await pages('chart', 'ka10080', { stk_cd: `${code}_AL`, tic_scope: '1', upd_stkpc_tp: '0', base_dt: LAST }, 'stk_min_pole_chart_qry', 'cntr_tm', 300))
                    .map(r => [r.cntr_tm, r.open_pric, r.high_pric, r.low_pric, r.cur_prc, r.trde_qty].map((v, i) => i ? Math.abs(Number(v)) : v)),
                daily: await pages('chart', 'ka10081', { stk_cd: `${code}_AL`, upd_stkpc_tp: '0', base_dt: LAST }, 'stk_dt_pole_chart_qry', 'dt', 3),
                program: await pages('mrkcond', 'ka90013', { date: LAST, stk_cd: `${code}_AL`, amt_qty_tp: '2' }, 'stk_daly_prm_trde_trnsn', 'dt', 15),
                investor: await pages('chart', 'ka10060', { dt: LAST, stk_cd: `${code}_AL`, amt_qty_tp: '1', trde_tp: '0', unit_tp: '1000' }, 'stk_invsr_orgn_chart', 'dt', 5),
            };
            fs.writeFileSync(file + '.part', zlib.gzipSync(JSON.stringify(stock))); fs.renameSync(file + '.part', file);
            console.log(done, '/', codes.length, code, '분봉', stock.minute.length, '일봉', stock.daily.length, '프로그램', stock.program.length, '투자자', stock.investor.length, '호출', calls);
        } catch (e) { if (e.fatal) throw e; errors++; console.log('실패', code, e.message); }
    }
    console.log('끝', codes.length, '호출', calls, '오류', errors);
})().catch(e => { console.error('중단', e.message); process.exit(1); });
