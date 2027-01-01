// 거래대금 돌파의 긴 비교 기간(최대 240거래일)용 과거 분봉 최고 거래대금 수집(2027-01-01). 읽기 전용 조회이며 서버의 /tmp에서만 돈다.
// 분봉 원본은 남기지 않고 날짜 · 종목 · 분봉 크기별 최고값만 남긴다. 서버가 쓰는 토큰 파일을 읽기만 한다(새 발급 없음). 다시 돌리면 받은 종목은 건너뛴다.
// 사용: node collect-maxima.cjs <앱 폴더> <출력 폴더> <첫날> <마지막 날> <종목코드,쉼표>
const fs = require('fs'), path = require('path');
const [app, out, FIRST, LAST, list] = process.argv.slice(2);
const { maximaOf } = require(path.join(app, 'watchlist-minutes')).createWatchlistMinutes({ directory: out });
const readToken = () => JSON.parse(fs.readFileSync(path.join(app, 'data/kiwoom-token/token.json'), 'utf8')).token;
let token = readToken(), calls = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function post(body, next) {
    for (let attempt = 0; attempt < 8; attempt++) {
        await sleep(400);
        calls++;
        const res = await fetch('https://api.kiwoom.com/api/dostk/chart', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json;charset=UTF-8', 'api-id': 'ka10080', 'cont-yn': next ? 'Y' : 'N', 'next-key': next } }).catch(() => ({ status: 0 }));
        if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
        if (!res.status) { await sleep(2000); continue; }
        const data = await res.json();
        const code = Number(data.return_code ?? 0), message = String(data.return_msg || '');
        if (/8005|Token|토큰/.test(message) && code !== 0) {
            await sleep(30000); const fresh = readToken();
            if (fresh === token && attempt > 2) throw Object.assign(new Error('토큰 거부, 중단'), { fatal: true });
            token = fresh; continue;
        }
        if (code === 5 || /초과/.test(message)) { await sleep(2000 * (attempt + 1)); continue; }
        if (code !== 0) throw new Error(message);
        return { rows: data.stk_min_pole_chart_qry || [], next: res.headers.get('cont-yn') === 'Y' ? res.headers.get('next-key') : '' };
    }
    throw new Error('재시도 초과');
}
(async () => {
    fs.mkdirSync(out, { recursive: true });
    const codes = list.split(',').filter(Boolean);
    let done = 0, errors = 0;
    for (const code of codes) {
        done++;
        const file = path.join(out, `${code}.json`);
        if (fs.existsSync(file)) continue;
        try {
            const days = {}; let next = '', oldest = '';
            for (let page = 0; page < 500; page++) {
                const res = await post({ stk_cd: `${code}_AL`, tic_scope: '1', upd_stkpc_tp: '0', base_dt: LAST }, next);
                for (const row of res.rows) { const day = String(row.cntr_tm).slice(0, 8); if (day >= FIRST && day <= LAST) (days[day] ||= []).push(row); }
                oldest = String(res.rows.at(-1)?.cntr_tm || '').slice(0, 8);
                // 가장 오래된 날은 다음 쪽에 이어지므로, 그보다 새 날만 바로 줄여 메모리를 아낀다
                for (const [day, rows] of Object.entries(days)) if (day > oldest && Array.isArray(rows[0]) === false && typeof rows[0] === 'object') days[day] = maximaOf(rows);
                if (!res.rows.length || oldest < FIRST || !res.next) break;
                next = res.next;
            }
            for (const [day, value] of Object.entries(days)) if (typeof value[0] === 'object') days[day] = maximaOf(value);
            fs.writeFileSync(file + '.part', JSON.stringify(days)); fs.renameSync(file + '.part', file);
            const kept = Object.keys(days).sort();
            console.log(done, '/', codes.length, code, '일수', kept.length, kept[0] || '-', '호출', calls);
        } catch (e) { if (e.fatal) throw e; errors++; console.log('실패', code, e.message); }
    }
    console.log('끝', codes.length, '호출', calls, '오류', errors);
})().catch(e => { console.error('중단', e.message); process.exit(1); });
