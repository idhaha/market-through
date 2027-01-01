'use strict';
// 전고 돌파 과거 날짜 채우기(2027-01-01): collect-long.cjs가 받은 키움 1분봉을 앱의 분 기록 모양(data/watchlist-minutes)으로 바꾼다. 증권사를 부르지 않는다.
// 사용: node dev/breakout-followup/backfill.cjs <collect-long 출력 폴더> <기존 watchlist-minutes 복사본> <출력 폴더> [collect-maxima 출력 폴더]
//  - <날짜>.jsonl: 2026-08-01 이후 거래일. 기존 파일이 있는 날은, 원본에 있는 종목의 가격 줄('t')을 1분봉 값으로 통째로 바꾼다(2027-01-01 사용자 지시: 나중에 추가해
//    감지 시각 뒤부터만 기록된 종목도 원래 감지됐을 대로). 프로그램 줄('p')과 실제 체결강도 값은 남긴다. 원본에 없는 종목의 줄은 그대로 둔다.
//  - amount-max.json: 7월 이후 분봉 최고 거래대금. 기존에 있는 날 · 종목은 기존 값을 그대로 둔다.
//  - 분 기록은 누적 스냅샷이다. 첫 분의 시가 · 거래대금이 살도록 그 앞 분에 누적 0(가격 = 첫 분 시가) 줄을 넣고, 거래가 없던 분 뒤에는 직전 분에 이월 줄을 넣는다.
//    분 줄에는 실제 시가 · 고가 · 저가를 뒤에 더 적고(앱이 있으면 그 값을 쓴다), 체결강도 · 프로그램은 없다.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const { createWatchlistMinutes } = require('../../watchlist-minutes');
const FROM = '20260801', OPEN = 480, CLOSE = 1200;
const [source, existing, out, older] = process.argv.slice(2);
if (!source || !existing || !out) throw new Error('인자: <원본> <기존> <출력>');
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error('출력 폴더가 비어 있지 않습니다: ' + out);
fs.mkdirSync(out, { recursive: true });

const { maximaOf } = createWatchlistMinutes({ directory: out });
const codes = new Set(fs.readdirSync(source).map(name => /^([0-9A-Za-z]{6})\.json\.gz$/.exec(name)?.[1]).filter(Boolean));
const power = new Map(); // '날짜|종목|분' → 실제로 기록된 체결강도
for (const name of fs.readdirSync(existing)) {
    const day = /^(\d{8})\.jsonl$/.exec(name)?.[1];
    if (!day) continue;
    const keep = [];
    for (const line of fs.readFileSync(path.join(existing, name), 'utf8').split('\n')) {
        let row;
        try { row = JSON.parse(line); } catch { continue; } // 빈 줄 · 깨진 줄
        if (row[0] !== 't' || !codes.has(row[2]) || day < FROM) keep.push(line);
        else if (row[8] != null) power.set(`${day}|${row[2]}|${row[1]}`, row[8]);
    }
    fs.writeFileSync(path.join(out, name), keep.length ? keep.join('\n') + '\n' : '');
}
let max = { v: 2, days: {}, members: {} };
try { max = JSON.parse(fs.readFileSync(path.join(existing, 'amount-max.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }

if (older) for (const name of fs.readdirSync(older)) {
    const code = /^([0-9A-Za-z]{6})\.json$/.exec(name)?.[1];
    if (!code) continue;
    for (const [day, value] of Object.entries(JSON.parse(fs.readFileSync(path.join(older, name), 'utf8')))) if (!max.days[day]?.[code]) (max.days[day] ||= {})[code] = value;
}

const count = { stocks: 0, stockDays: 0, maxima: 0, rows: 0 };
const files = new Map(); // 날짜 → 붙일 줄 묶음
for (const file of fs.readdirSync(source).sort()) {
    const code = /^([0-9A-Za-z]{6})\.json\.gz$/.exec(file)?.[1];
    if (!code) continue;
    count.stocks++;
    const byDay = new Map();
    for (const [time, open, high, low, close, qty] of JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(source, file)))).minute) {
        const minute = Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12)), day = time.slice(0, 8);
        if (!(minute >= OPEN && minute <= CLOSE) || !(close > 0)) continue;
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push({ time, minute, open, high, low, close, qty });
    }
    for (const [day, list] of byDay) {
        list.sort((a, b) => a.minute - b.minute);
        if (!max.days[day]?.[code]) {
            (max.days[day] ||= {})[code] = maximaOf(list.map(r => ({ cntr_tm: r.time, cur_prc: r.close, trde_qty: r.qty })));
            count.maxima++;
        }
        if (day < FROM) continue;
        const first = list[0].open > 0 ? list[0].open : list[0].close, lines = [];
        let volume = 0, amount = 0, top = first, bottom = first, last = { minute: list[0].minute - 1, price: first };
        const line = (minute, price, ...bar) => lines.push(JSON.stringify(['t', minute, code, price, top, bottom, volume, Math.round(amount * 1000) / 1000, power.get(`${day}|${code}|${minute}`) ?? null, ...bar]));
        line(last.minute, first, 0, 0, 0);
        for (const r of list) {
            if (r.minute - last.minute > 1) line(r.minute - 1, last.price, 0, 0, 0);
            volume += r.qty; amount += r.close * r.qty / 1e6;
            top = Math.max(top, r.high); bottom = r.low > 0 ? Math.min(bottom, r.low) : bottom;
            const open = r.open > 0 ? r.open : r.close;
            line(r.minute, r.close, open, r.high > 0 ? r.high : Math.max(open, r.close), r.low > 0 ? r.low : Math.min(open, r.close));
            last = { minute: r.minute, price: r.close };
        }
        if (!files.has(day)) files.set(day, []);
        files.get(day).push(lines.join('\n') + '\n');
        count.stockDays++; count.rows += lines.length;
    }
}
for (const [day, chunks] of files) {
    const target = path.join(out, `${day}.jsonl`);
    const tail = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    fs.appendFileSync(target, (tail && !tail.endsWith('\n') ? '\n' : '') + chunks.join(''));
}
fs.writeFileSync(path.join(out, 'amount-max.json'), JSON.stringify(max));
const names = fs.readdirSync(out).filter(name => name.endsWith('.jsonl')).sort();
console.log(JSON.stringify({ ...count, days: names.length, first: names[0], last: names.at(-1), maxDays: Object.keys(max.days).length,
    bytes: fs.readdirSync(out).reduce((sum, name) => sum + fs.statSync(path.join(out, name)).size, 0) }));
