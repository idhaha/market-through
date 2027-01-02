(() => {
    'use strict';
    // 멀티 트래킹 창(2026-12-08, docs/MULTI_TRACKING_POLICY.md). 서버는 저장 파일만 읽어 답하며 이 화면은 증권사를 부르는 API를 쓰지 않는다.
    const OPEN = 480, CLOSE = 1200, SPAN = CLOSE - OPEN, AXIS = 36, BATCH = 20, FULL_EVERY = 10 * 60000;
    // 테마 테두리 색의 팔레트와 고르는 규칙은 theme-palette.js(순위 표의 테마 칸과 같은 색을 쓰려고 공용으로 뺐다, 2026-12-29).
    const PALETTE = window.ThemePalette.PALETTE;
    const $ = id => document.getElementById(id);
    // 멀티 차트 모드(2026-12-27, multi-chart.html): 같은 화면을 전고 돌파 표의 종목으로 보여 준다. 순위 · 추세 · 테마 이동은 없다.
    const CHART = document.body.dataset.mode === 'chart';
    let chartRev = null;
    // 수급 색은 종목 수급 카드(rank-supply-chart.js)의 선 · 글자색과 같다
    const FLOWS = [['외', '#e11d48'], ['기', '#16a34a'], ['프', '#8b5cf6']];
    const main = $('main');

    // ---- 로그인 연결: 주소의 #token=은 여는 토큰(한 번)이고, 창 토큰으로 바꿔 X-MT-Token으로 보낸다. 브라우저 쿠키 로그인도 그대로 된다.
    let token = sessionStorage.getItem('multi-tracking-token') || '', linkError = '';
    window.MarketAlertWindow?.start({ headers: () => token ? { 'X-MT-Token': token } : null }); // 시장경보(2026-12-12)
    async function exchange(launch) {
        try {
            const response = await fetch('/api/multi-tracking/window-exchange', { method: 'POST', headers: { 'X-MT-Launch': launch } });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw Error(body.error || '연결하지 못했습니다. 메인 화면에서 다시 여세요.');
            token = body.token; linkError = ''; sessionStorage.setItem('multi-tracking-token', token);
        } catch (error) { if (!token) linkError = error.message; }
    }
    const launch = new URLSearchParams(location.hash.slice(1)).get('token');
    if (launch) history.replaceState(null, '', location.pathname);
    let ready = launch ? exchange(launch) : Promise.resolve();
    async function request(url, options = {}) {
        await ready;
        if (linkError) throw Error(linkError);
        const response = await fetch(url, { cache: 'no-store', ...options, headers: { ...(options.headers || {}), ...(token ? { 'X-MT-Token': token } : {}) } });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(Error(body.error || (response.status === 401 ? '로그인이 필요합니다.' : '서버 조회에 실패했습니다.')), { status: response.status });
        return body;
    }

    // 이평선(day-ma.js)의 일봉은 이 창의 저장분 조회로 받는다
    window.RankDayMaSource = (target, from, to) => request('/api/multi-tracking/day-ma?' + new URLSearchParams({ target, from, to }));
    const timeOf = (day, minute) => Date.parse(day + 'T' + hhmm(minute) + ':00+09:00');

    // ---- 설정 기억(2026-12-09): 서버의 설정 파일에 저장해 어느 PC에서 열어도 같다. 이 PC의 localStorage는 서버를 읽기 전의 임시값이다.
    const PREFS = ['candle', 'tab', 'rankview', 'cols', 'height', 'range', 'strong', 'trend', 'method', 'mas', 'map', 'gap', 'angles', 'anglep', 'rates', 'ratep', 'step', 'bars', 'hits', 'unit', 'pins', 'topmost', 'theme-colors'], PREF = 'multi-tracking-';
    let unsent = null;
    // 핀(2026-12-09): 핀을 누른 종목은 체결강도 범위 · 추세 필터에 걸려도 늘 보인다. 찾기는 핀 종목에도 적용한다. 코드를 쉼표로 이어 저장한다.
    let pins = new Set();
    const loadPins = text => { pins = new Set((text || '').split(',').filter(code => /^[0-9A-Za-z]{6}$/.test(code))); };
    const PIN_SVG = locked => '<svg viewBox="0 0 28 24" aria-hidden="true"><path d="M5 2h10v2l-2 1v5l3 3v2H4v-2l3-3V5L5 4zM9 15h2v6H9z"/>' + (locked ? '<path d="M18 13v-3a3 3 0 0 1 6 0v3" fill="none" stroke="currentColor" stroke-width="2"/><rect x="17" y="12" width="8" height="9" rx="1"/>' : '') + '</svg>';
    function remember(key, value) {
        localStorage.setItem(PREF + key, value);
        touched.add(key);
        if (!unsent) {
            unsent = {};
            setTimeout(async () => { // 한 번에 여러 값이 바뀌면 묶어 보낸다
                const body = JSON.stringify({ settings: unsent });
                unsent = null;
                try { await request('/api/multi-tracking/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); }
                catch { toast('설정을 서버에 저장하지 못했습니다. 이 PC에만 남습니다.'); }
            });
        }
        unsent[key] = String(value);
    }
    const touched = new Set(); // 서버 설정이 오기 전에 이 창에서 바꾼 것은 덮어쓰지 않는다
    async function loadSettings() {
        let saved;
        try { saved = (await request('/api/multi-tracking/settings')).settings; }
        catch { return; } // 못 읽으면 이 PC의 값으로 연다
        for (const key of PREFS) {
            if (touched.has(key)) continue;
            if (saved) { if (saved[key] == null) localStorage.removeItem(PREF + key); else localStorage.setItem(PREF + key, saved[key]); }
            else if (localStorage.getItem(PREF + key) != null) remember(key, localStorage.getItem(PREF + key)); // 서버에 처음: 이 PC의 값을 올린다
        }
        if (saved) applySettings();
    }

    // ---- 상태
    let tab = 'reg', overview = null, days = [], hover = null, dragging = null, busy = false, again = null, fullAt = 0, structureKey = '';
    const cache = new Map();        // 날짜 → 종목 → { price, strength, supply }
    const received = new Map();     // 종목 → 오늘 자료를 마지막으로 받은 분
    const rankOrder = { turnover: [], views: [] }; // 순위 탭에서 목록마다 보던 칸 순서(순위가 바뀌어도 제자리)
    // 순위 탭: 거래대금 순위와 실시간 조회순위를 섞지 않고 따로 놓는다. 보기: 모두 · 대금순위만 · 조회순위만
    const RANKS = { turnover: { title: '거래대금 순위', color: '#b45309' }, views: { title: '실시간 조회순위', color: '#0e7490' } };
    let rankView = 'all';
    const rankKinds = () => rankView === 'all' ? Object.keys(RANKS) : [rankView];
    const tiles = new Map();
    // 확대 구간: 불러온 날들을 이어 붙인 시간축의 분 위치 [처음, 끝]. null이면 전체. 모든 칸이 함께 쓴다.
    let zoom = null, zoomDrag = null;
    const MIN_ZOOM = 10;
    // 가로축: 불러온 날을 이어 붙인다. 장중의 오늘 칸은 지금 + 1시간(10분 단위로 올림)까지만 폭을 주고(2026-12-09 사용자 요청: 오전에는 차트가 안 보임),
    // 지난날과 장이 끝난 뒤의 오늘은 08:00~20:00 전체다. 오늘은 맨 뒤 칸이라 앞 날의 위치는 변하지 않는다.
    const dayWidth = i => days[i] === overview?.today && overview.live && Number.isFinite(overview.minute)
        ? Math.max(60, Math.min(SPAN, Math.ceil((overview.minute + 60) / 10) * 10 - OPEN)) : SPAN;
    const dayStart = i => { let sum = 0; for (let j = 0; j < i; j++) sum += dayWidth(j); return sum; };
    const viewTotal = () => dayStart(days.length);
    const viewRange = () => zoom || [0, viewTotal()];
    const positionAt = f => { const [from, to] = viewRange(); return from + f * (to - from); };
    const pointAt = u => { let i = 0; while (i < days.length - 1 && u >= dayStart(i + 1)) i++; return { i, m: OPEN + Math.round(Math.max(0, Math.min(dayWidth(i), u - dayStart(i)))) }; };
    const dataOf = (code, day) => cache.get(day)?.get(code) || null;
    let curve = null; // 장중 오늘 축이 마감까지 얼마나 더 자라는지(서버가 지난날에서 읽음, C 방식)
    const say = text => { const box = $('message'); box.textContent = text || ''; box.hidden = !text; };
    const toast = text => { const box = $('toast'); box.textContent = text; box.style.display = 'block'; clearTimeout(box.timer); box.timer = setTimeout(() => box.style.display = 'none', 2500); };
    const kstNow = () => new Date(Date.now() + 9 * 3600000);
    const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    const won = v => Math.round(v).toLocaleString('ko-KR');
    // 오른쪽 세로축 수급 글자: 종목수급 카드와 같은 단위(1000 이상은 천주, 미만은 주)
    const shares = v => { const thousand = Math.abs(v) >= 1000; return (thousand ? Math.trunc(v / 1000) : Math.round(v)).toLocaleString('ko-KR') + (thousand ? '천주' : '주'); };
    // 금액 보기(2026-12-10): 분마다 늘어난 수량에 그 분의 가격(분봉 종가)을 곱해 쌓는다. 지난 분의 값은 이후 가격이 변해도 바뀌지 않아 선이 출렁이지 않는다.
    // 금액 글자: 10의 거듭제곱 단위(천 · 만 · 십만 · 백만 · 천만 · 억 · 십억 · 백억 · 천억 · 조 · 십조 · 백조 · 천조 · 경 …) 앞에 1~9.9를 붙인다. 예) 2.5천억, -4억
    const MONEY_UNITS = ['', '', '', '천', '만', '십만', '백만', '천만', '억', '십억', '백억', '천억', '조', '십조', '백조', '천조', '경', '십경', '백경', '천경'];
    const money = v => {
        const a = Math.abs(v);
        if (a < 1000) return Math.round(v).toLocaleString('ko-KR') + '원';
        const power = Math.min(MONEY_UNITS.length - 1, Math.floor(Math.log10(a) + 1e-9)), scaled = v / 10 ** power;
        return String(Math.round(scaled * 10) / 10) + MONEY_UNITS[power];
    };
    const amounts = new WeakMap();
    function flowRows(part) {
        if (!part) return [];
        if (CHART && part.supplyKind === 'amount') return part.supply; // 전고 돌파 표에서 남긴 프로그램 순매수는 이미 금액(원)이다
        if (!CHART && $('unit').value !== 'amt') return part.supply;
        const hit = amounts.get(part.supply);
        if (hit && hit.prices === part.price.rows) return hit.rows;
        const prices = part.price.rows, before = [0, 0, 0], total = [0, 0, 0];
        let k = 0, last = null;
        const rows = part.supply.map(row => {
            while (k < prices.length && prices[k][0] <= row[0]) { last = prices[k].at(-1); k++; }
            const price = last ?? prices[0]?.at(-1), out = [row[0]];
            for (let j = 0; j < 3; j++) {
                const value = row[j + 1];
                if (value === 0) out.push(0); // 0은 자료 없음(선을 끊는다)
                else if (value == null || !price) out.push(null);
                else { total[j] += (value - before[j]) * price; before[j] = value; out.push(total[j]); }
            }
            return out;
        });
        amounts.set(part.supply, { prices, rows });
        return rows;
    }
    const qty = v => v == null ? '—' : Math.abs(v) >= 1000 ? Math.trunc(v / 1000).toLocaleString('ko-KR') + '천' : String(v);

    function readColors() { try { return JSON.parse(localStorage.getItem('multi-tracking-theme-colors')) || {}; } catch { return {}; } }
    function colorOf(theme) {
        if (!theme) return window.ThemePalette.NONE;
        const colors = readColors();
        if (colors[theme] == null) { colors[theme] = window.ThemePalette.assign(colors, theme); remember('theme-colors', JSON.stringify(colors)); }
        return PALETTE[colors[theme] % PALETTE.length];
    }
    // 화면에 같이 보이는 테마들의 색(2026-12-29): 겹치거나 이웃끼리 비슷하면 옮긴다(규칙은 theme-palette.js).
    function separateColors(themes) {
        const result = window.ThemePalette.separate(readColors(), themes);
        if (result.changed) remember('theme-colors', JSON.stringify(result.colors));
    }

    // ---- 지금 탭의 종목
    function stocksOfTab() {
        if (!overview) return [];
        if (tab === 'reg') return overview.stocks.map(stock => ({ ...stock, registered: true }));
        return rankKinds().flatMap(rankList);
    }
    // 한 순위 목록: 순번은 그 목록의 순위. 두 목록에 모두 있는 종목은 양쪽에 놓는다.
    function rankList(kind) {
        const items = new Map(overview.rank.items.filter(item => item[kind] != null).sort((a, b) => a[kind] - b[kind])
            .map(item => [item.code, { ...item, no: item[kind], list: kind }]));
        rankOrder[kind] = rankOrder[kind].filter(code => items.has(code));
        for (const code of items.keys()) if (!rankOrder[kind].includes(code)) rankOrder[kind].push(code);
        return rankOrder[kind].map(code => items.get(code));
    }
    // 테마 묶음(2026-12-12 바꿈): 테마명이 '반도체, 엔비디아'처럼 쉼표로 여러 단어면 맨 앞 단어(대표 테마)의 묶음 하나에 둔다.
    // 예전(2026-12-09)에는 등록 종목이 가장 많은 단어였으나, 드롭다운으로 고른 단어를 맨 앞으로 옮기면 그 묶음으로 가야 해서 맨 앞 단어로 정했다.
    const latestStrength = code => dataOf(code, days.at(-1))?.strength.at(-1)?.[1];
    const wordsOf = theme => [...new Set((theme || '').split(/[,，]/).map(word => word.trim()).filter(Boolean))];
    const groupNamer = () => stock => wordsOf(stock.theme)[0] || '';
    // 묶음 순서는 등록 목록에서 그 묶음이 처음 나오는 순서, 테마 없음은 맨 뒤
    const groupOrder = (all, nameOf) => [...new Set(all.map(nameOf).filter(Boolean)), ''];
    const groupsOf = stocks => {
        const nameOf = groupNamer(overview.stocks);
        return groupOrder(overview.stocks, nameOf).map(theme => ({ theme, list: stocks.filter(stock => nameOf(stock) === theme) })).filter(group => group.list.length);
    };

    // ---- 자료 받기: 지난날은 한 번, 오늘은 바뀐 분만(10분마다 전체)
    function merge(code, day, part, since) {
        if (!cache.has(day)) cache.set(day, new Map());
        const old = since ? dataOf(code, day) : null;
        const join = (before, after) => [...(before || []).filter(row => row[0] < since), ...after];
        const changed = !!old && old.price.type !== part.price.type; // 선 ↔ 캔들이 바뀌면 바뀐 분만 받은 자료로는 하루를 이을 수 없다(아래에서 하루치를 다시 받는다)
        cache.get(day).set(code, old ? {
            price: old.price.type === part.price.type ? { type: part.price.type, rows: join(old.price.rows, part.price.rows) } : part.price,
            strength: join(old.strength, part.strength), supply: join(old.supply, part.supply), cell: part.cell, axis: part.axis, base: part.base,
            amount: part.amount ? join(old.amount, part.amount) : undefined, supplyKind: part.supplyKind
        } : part);
        return changed;
    }
    async function fetchCodes(day, codes, since) {
        for (let i = 0; i < codes.length; i += BATCH) {
            const part = codes.slice(i, i + BATCH);
            const body = await request('/api/multi-tracking/data?' + new URLSearchParams({ date: day, codes: part.join(','), since: String(since), ...(CHART ? { chart: '1' } : {}) }));
            const redo = [];
            for (const [code, value] of Object.entries(body.stocks)) if (merge(code, day, value, since)) redo.push(code);
            if (body.curve) curve = body.curve;
            if (redo.length && since) await fetchCodes(day, redo, 0);
        }
    }
    // recheck: 탭 전환 · 창을 다시 볼 때. 지난날인데 아직 선으로 남은 종목(캔들이 저장되기 전에 읽음)을 다시 읽는다.
    async function loadData(full, recheck) {
        const codes = [...new Set(stocksOfTab().map(stock => stock.code))];
        if (!codes.length) return;
        const today = overview.today;
        for (const day of days) {
            const missing = codes.filter(code => !dataOf(code, day));
            if (day !== today) { await fetchCodes(day, codes.filter(code => !dataOf(code, day) || recheck && dataOf(code, day).price.type === 'line'), 0); continue; }
            if (missing.length) await fetchCodes(day, missing, 0);
            const known = codes.filter(code => !missing.includes(code));
            // 다른 탭을 보는 동안 받지 않은 종목이 있을 수 있으므로, 함께 받는 종목 중 가장 오래된 분부터 받는다.
            const since = full ? 0 : Math.max(0, Math.min(...known.map(code => received.get(code) || 0)) - 5);
            if (known.length) await fetchCodes(day, known, since);
            for (const code of codes) received.set(code, overview.minute);
        }
    }
    // kind: 'tick'(장중 1분) · 'full'(창 열기 · 다시 연결) · 'view'(탭 · 날짜를 바꿈 · 창을 다시 봄)
    async function reload(kind = 'tick') {
        if (busy) { again = again === 'full' ? again : kind; return; }
        busy = true;
        try {
            const next = await request(CHART ? '/api/multi-tracking/chart-overview' : '/api/multi-tracking/overview');
            if (overview && (overview.today !== next.today || overview.sessionDay !== next.sessionDay)) { cache.clear(); received.clear(); days = []; zoom = null; }
            overview = next;
            if (CHART) syncChartDate();
            if (!days.length) days = [overview.sessionDay];
            const full = kind === 'full' || Date.now() - fullAt >= FULL_EVERY;
            if (kind === 'full') cache.clear();
            await loadData(full, kind === 'view');
            if (full) fullAt = Date.now();
            say('');
            paint();
        } catch (error) { say(error.message); }
        finally {
            busy = false;
            if (again) { const next = again; again = null; void reload(next); }
        }
    }

    // ---- 그리기
    // 멀티 차트(2026-12-28): 분봉 크기(1 · 2 · 3 · 5 · 10분, 기본 3). 1분 자료를 08:00부터 크기 단위로 묶는다.
    // 가격은 시 · 고 · 저 · 종, 체결강도 · 프로그램은 묶음의 마지막 값, 거래대금은 합. 묶음의 시각은 시작 분이다.
    const barSize = () => CHART ? Number($('candle')?.value) || 3 : 1;
    const bucketOf = minute => { const n = barSize(); return n === 1 ? minute : OPEN + Math.floor((minute - OPEN) / n) * n; };
    const barMemo = new WeakMap();
    function barred(part) {
        if (!CHART || !part) return part;
        const n = barSize(), hit = barMemo.get(part);
        if (hit && hit.n === n) return hit.value;
        const pack = (rows, fold) => {
            const groups = new Map();
            for (const row of rows || []) { const key = bucketOf(row[0]); groups.set(key, groups.has(key) ? fold(groups.get(key), row, key) : fold(null, row, key)); }
            return [...groups.values()];
        };
        const last = (before, row, key) => [key, ...row.slice(1)];
        const candle = (before, row, key) => before ? [key, before[1], Math.max(before[2], row[2]), Math.min(before[3], row[3]), row[4]] : [key, row[1], row[2], row[3], row[4]];
        const price = part.price.type === 'candle' ? { type: 'candle', rows: pack(part.price.rows, candle) } : { type: 'line', rows: pack(part.price.rows, last) };
        const value = { ...part, price, strength: pack(part.strength, last), supply: pack(part.supply, last), amount: pack(part.amount, (before, row, key) => [key, (before?.[1] || 0) + row[1]]) };
        barMemo.set(part, { n, value });
        return value;
    }
    const rowAt = (rows, minute) => rows?.find(row => row[0] === minute) || null;
    function draw(tile) {
        const { code, canvas } = tile, w = canvas.clientWidth, h = canvas.clientHeight, ratio = devicePixelRatio || 1;
        if (!w || !overview) return;
        canvas.width = w * ratio; canvas.height = h * ratio;
        const c = canvas.getContext('2d'); c.scale(ratio, ratio); c.clearRect(0, 0, w, h);
        const parts = CHART ? 4 : 3, pw = w - AXIS, plot = h - 12, third = plot / parts, bar = barSize();
        const [from, to] = viewRange(), perMinute = pw / (to - from), dw = SPAN * perMinute;
        const areas = CHART
            ? { price: [3, third - 6], amount: [third + 3, third - 6], strength: [third * 2 + 6, third - 11], supply: [third * 3 + 3, third - 6] }
            : { price: [3, third - 6], strength: [third + 6, third - 11], supply: [third * 2 + 3, third - 6] };
        const starts = days.map((day, i) => dayStart(i));
        const x = (i, m) => (starts[i] + m - OPEN - from) * perMinute;
        const seen = (i, m) => { const u = starts[i] + m - OPEN; return u >= from && u <= to; };
        // 확대하면 밖의 점을 잇는 선이 옆 축 · 옆 영역으로 넘치지 않게 영역마다 자른다
        const clipped = ([top, height], paint) => { c.save(); c.beginPath(); c.rect(0, top - 2, pw, height + 4); c.clip(); paint(); c.restore(); };
        const data = days.map(day => barred(dataOf(code, day)));
        // 추세 조건을 만족한 시점의 점(마지막 날만): 선 위에 흰 테두리의 검은 점
        // 점은 보이는 모든 날에 찍는다(더 불러온 지난날 포함, 2026-12-12)
        const trends = $('trend').value === 'all' ? [] : days.map(day => trendHits(code, true, day));
        const dotsAt = (pick, rowsOf, index, y, area) => {
            c.save(); c.beginPath(); c.rect(0, area[0] - 3, pw, area[1] + 6); c.clip();
            days.forEach((day, i) => {
                const minutes = trends[i] && pick(trends[i]), rows = rowsOf(i);
                if (!minutes?.length || !rows) return;
                for (const m of minutes) {
                    const row = rowAt(rows, m);
                    if (!row || row[index] == null || row[index] === 0 || !seen(i, m)) continue;
                    c.beginPath(); c.arc(x(i, m), y(row[index]), 3, 0, Math.PI * 2);
                    c.fillStyle = '#0f172a'; c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 1; c.stroke();
                }
            });
            c.restore();
        };
        const range = values => { let lo = Infinity, hi = -Infinity; for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; } if (lo > hi) return [0, 1]; return lo === hi ? [lo - 1, hi + 1] : [lo, hi]; };
        const scaleY = ([top, height], [lo, hi]) => v => top + height - (v - lo) / (hi - lo) * height;
        // 체결강도 100% 선과 수급 중심선(0)은 같은 점선
        const baseline = py => { c.save(); c.strokeStyle = '#64748b'; c.lineWidth = 1; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(0, Math.round(py) + .5); c.lineTo(pw, Math.round(py) + .5); c.stroke(); c.restore(); };
        const empty = area => { c.fillStyle = '#94a3b8'; c.textAlign = 'center'; c.fillText('저장 자료 없음', pw / 2, area[0] + area[1] / 2 + 3); c.textAlign = 'left'; };
        c.font = '10px sans-serif'; c.lineWidth = 1; c.strokeStyle = '#e2e8f0';
        for (const y of CHART ? [third, third * 2, third * 3, plot] : [third, third * 2, plot]) { c.beginPath(); c.moveTo(0, y); c.lineTo(pw, y); c.stroke(); }
        const inside = px => px >= 0 && px <= pw;
        days.forEach((day, i) => {
            const start = x(i, OPEN);
            if (i && inside(start)) { c.strokeStyle = '#94a3b8'; c.beginPath(); c.moveTo(start, 0); c.lineTo(start, plot); c.stroke(); }
            const open = x(i, 540 + (overview.openDelays?.[day] || 0));
            if (inside(open)) { c.save(); c.setLineDash([2, 3]); c.strokeStyle = '#94a3b8'; c.beginPath(); c.moveTo(open, 0); c.lineTo(open, plot); c.stroke(); c.restore(); }
            c.fillStyle = '#64748b';
            if (zoom) return;
            if (days.length === 1) {
                const marks = dayWidth(i) < SPAN ? Array.from({ length: Math.floor(dayWidth(i) / 60) + 1 }, (_, k) => OPEN + k * 60) : [480, 720, 960, 1200];
                for (const m of marks) c.fillText(String(Math.floor(m / 60)).padStart(2, '0'), Math.min(pw - 12, x(i, m)), h - 2);
            }
            else if (dw >= 30 || i % Math.ceil(30 / dw) === 0) c.fillText(day.slice(5), start + 2, h - 2);
        });
        if (zoom) {
            // 확대 중 눈금: 글자가 겹치지 않는 간격의 시각(여러 날이면 날이 시작하는 곳은 날짜)
            const step = [1, 2, 5, 10, 15, 30, 60, 120, 240].find(size => size * perMinute >= 38) || SPAN;
            c.fillStyle = '#64748b';
            days.forEach((day, i) => { for (let m = OPEN; m < CLOSE; m += step) if (seen(i, m) && x(i, m) <= pw - 26) c.fillText(days.length > 1 && m === OPEN ? day.slice(5) : hhmm(m), x(i, m) + 1, h - 2); });
        }
        // 다른 카드와 같은 일봉 기준 이평선(5 · 10 · 20 · 60일, docs/MINUTE_DAILY_MA.md). 세로축은 가격으로만 정하고 밖은 잘린다.
        const averages = y => {
            const points = data.flatMap((part, i) => (part?.price.rows || []).map(row => ({ t: timeOf(days[i], row[0]), i, m: row[0], open: row[1] })));
            const [top, height] = areas.price;
            window.RankDayMa?.draw(c, { target: 'stock:' + code, candles: points, visible: points.filter(p => seen(p.i, p.m)), x: p => x(p.i, p.m), y,
                left: 0, right: pw, top: top - 2, bottom: top + height + 2, redraw: () => { if (tile.visible && tiles.size) draw(tile); } });
        };
        // 가격: 선(오늘) 또는 캔들(지난날)
        const hasPrice = data.some(part => part?.price.rows.length);
        const priceValues = data.flatMap((part, i) => {
            if (!part) return [];
            const rows = part.price.rows.filter(row => seen(i, row[0]));
            return part.price.type === 'candle' ? rows.flatMap(row => [row[2], row[3]]) : rows.map(row => row[1]);
        });
        if (hasPrice) {
            const y = scaleY(areas.price, range(priceValues));
            clipped(areas.price, () => data.forEach((part, i) => {
                if (!part?.price.rows.length) return;
                const rows = part.price.rows;
                if (part.price.type === 'line') {
                    c.strokeStyle = '#334155'; c.lineWidth = 1.3; c.beginPath();
                    rows.forEach((row, k) => k ? c.lineTo(x(i, row[0]), y(row[1])) : c.moveTo(x(i, row[0]), y(row[1])));
                    c.stroke(); c.lineWidth = 1;
                    return;
                }
                // 폭이 좁으면 몇 분씩 묶어 그린다(약 2px마다 한 봉)
                const size = CHART ? Math.max(bar, Math.ceil(Math.ceil(2 / perMinute) / bar) * bar) : Math.max(1, Math.ceil(2 / perMinute)), groups = new Map();
                const width = Math.max(1.5, Math.min(9, size * perMinute * .7));
                for (const row of rows) { const key = Math.floor((row[0] - OPEN) / size); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); }
                for (const group of groups.values()) {
                    const o = group[0][1], close = group.at(-1)[4], px = x(i, group[0][0]);
                    c.strokeStyle = c.fillStyle = close >= o ? '#dc2626' : '#2563eb';
                    c.beginPath(); c.moveTo(px + width / 2, y(Math.max(...group.map(row => row[2])))); c.lineTo(px + width / 2, y(Math.min(...group.map(row => row[3])))); c.stroke();
                    c.fillRect(px, Math.min(y(o), y(close)), width, Math.max(1, Math.abs(y(o) - y(close))));
                }
            }));
            averages(y);
            // 오른쪽 등락률(2026-12-18): 최고 · 최저 · 현재가를 그날 전일 종가 대비 %로 적는다(전일 종가를 모르면 적지 않는다)
            const lastPart = data.at(-1), base = lastPart?.base, lastRow = lastPart?.price.rows.at(-1);
            if (base > 0 && lastRow) {
                const [lo, hi] = range(priceValues), now = lastPart.price.type === 'candle' ? lastRow[4] : lastRow[1], [top, height] = areas.price;
                const pct = v => { const r = (v / base - 1) * 100; return (r > 0 ? '+' : '') + r.toFixed(1) + '%'; };
                const colorOf = v => v > base ? '#dc2626' : v < base ? '#2563eb' : '#475569';
                const put = (v, py, bold) => { let size = 10; c.font = (bold ? 'bold ' : '') + size + 'px sans-serif'; while (size > 7 && c.measureText(pct(v)).width > AXIS - 4) { size--; c.font = (bold ? 'bold ' : '') + size + 'px sans-serif'; } c.fillStyle = colorOf(v); c.textAlign = 'left'; c.fillText(pct(v), pw + 3, Math.max(top + 8, Math.min(top + height - 1, py + 3))); c.font = '10px sans-serif'; };
                const ny = y(now), spots = [[hi, y(hi)], [lo, y(lo)]].filter(([, py]) => Math.abs(py - ny) >= 10 && !(hi === lo));
                for (const [v, py] of spots) put(v, py, false);
                put(now, ny, true);
            }
        } else empty(areas.price);
        // 거래대금(멀티 차트만, 2026-12-28): 분봉 크기별 합계 막대. 캔들이면 종가가 시가 이상일 때 빨강, 아니면 파랑. 세로축은 보이는 구간의 최대값.
        if (CHART) {
            const volumes = data.flatMap((part, i) => (part?.amount || []).filter(row => seen(i, row[0])).map(row => row[1]));
            if (volumes.length) {
                const top = Math.max(...volumes) || 1, [areaTop, areaHeight] = areas.amount, floor = areaTop + areaHeight;
                const y = value => floor - value / top * areaHeight, width = Math.max(1.5, Math.min(9, bar * perMinute * .7));
                clipped(areas.amount, () => data.forEach((part, i) => {
                    for (const row of part?.amount || []) {
                        const candle = part.price.type === 'candle' ? rowAt(part.price.rows, row[0]) : null;
                        c.fillStyle = candle ? (candle[4] >= candle[1] ? 'rgba(220,38,38,.75)' : 'rgba(37,99,235,.75)') : 'rgba(100,116,139,.75)';
                        c.fillRect(x(i, row[0]), y(row[1]), width, Math.max(1, floor - y(row[1])));
                    }
                }));
                c.fillStyle = '#475569'; c.font = '10px sans-serif';
                let size = 10, text = money(top * 1000000);
                while (size > 7 && c.measureText(text).width > AXIS - 4) { size--; c.font = size + 'px sans-serif'; }
                c.fillText(text, pw + 3, areaTop + 8); c.font = '10px sans-serif';
            } else empty(areas.amount);
        }
        // 체결강도: 100%가 늘 영역 가운데. 강도 축 선택이 숫자면 모든 종목이 같은 범위이고 넘는 부분은 그리지 않는다(영역에서 잘림. 세로선 값은 실제 값).
        // '자동'이면 종목마다 자료가 다 들어오게 연다.
        const strong = data.flatMap(part => part ? part.strength.map(row => row[1]) : []);
        if (strong.length) {
            let gap = Number($('range').value);
            if ($('range').value === 'auto') {
                let far = 0;
                data.forEach((part, i) => { for (const row of part?.strength || []) if (seen(i, row[0])) far = Math.max(far, Math.abs(row[1] - 100)); });
                gap = Math.max(10, Math.ceil(far / 10) * 10);
            }
            const lo = 100 - gap, hi = 100 + gap, y = scaleY(areas.strength, [lo, hi]), base = y(100);
            const [top, height] = areas.strength;
            for (const [from, to, color, fill] of [[top - 1, base, '#dc2626', 'rgba(220,38,38,.18)'], [base, top + height + 1, '#2563eb', 'rgba(37,99,235,.18)']]) {
                c.save(); c.beginPath(); c.rect(0, from, pw, to - from); c.clip();
                data.forEach((part, i) => {
                    const rows = part?.strength;
                    if (!rows?.length) return;
                    const path = () => { c.beginPath(); rows.forEach((row, k) => k ? c.lineTo(x(i, row[0]), y(row[1])) : c.moveTo(x(i, row[0]), y(row[1]))); };
                    path(); c.lineTo(x(i, rows.at(-1)[0]), base); c.lineTo(x(i, rows[0][0]), base); c.closePath(); c.fillStyle = fill; c.fill();
                    path(); c.strokeStyle = color; c.stroke();
                });
                c.restore();
            }
            baseline(base);
            const label = (value, py, color) => { c.fillStyle = color; c.fillText(Math.round(value) + '%', pw + 4, py + 3); };
            label(100, base, '#0f172a'); label(hi, y(hi), '#dc2626'); label(lo, y(lo), '#2563eb');
            dotsAt(t => t.s, i => data[i]?.strength, 1, y, areas.strength);
        } else empty(areas.strength);
        // 종목수급: 0은 그리지 않고 선을 끊는다(종목 수급 카드와 같은 정책)
        const flowData = data.map(flowRows), amount = CHART || $('unit').value === 'amt';
        // 멀티 차트는 금액으로 그린다(전고 돌파 표 기록만 있는 종목은 프로그램만 있다).
        const hasFlow = flowData.some(rows => rows.some(row => row[1] != null || row[2] != null || row[3] != null));
        const flows = data.flatMap((part, i) => part ? flowData[i].filter(row => seen(i, row[0])).flatMap(row => [row[1], row[2], row[3]]).filter(v => v != null) : []);
        if (hasFlow) {
            const [flowLow, flowHigh] = range([...flows, 0]), y = scaleY(areas.supply, [flowLow, flowHigh]);
            baseline(y(0));
            // 오른쪽 세로축: 최대 · 0 · 최소(종목수급 카드와 같은 단위). 칸 폭에 맞게 글자를 줄이고, 겹치면 0 글자를 뺀다.
            const flowAxis = (value, py) => {
                let size = 10, text = value === 0 ? '0' : amount ? money(value) : shares(value);
                c.font = size + 'px sans-serif';
                while (size > 7 && c.measureText(text).width > AXIS - 4) { size--; c.font = size + 'px sans-serif'; }
                c.fillStyle = '#475569'; c.textAlign = 'left'; c.fillText(text, pw + 3, Math.max(areas.supply[0] + 7, Math.min(areas.supply[0] + areas.supply[1] - 1, py + 3)));
                c.font = '10px sans-serif';
            };
            flowAxis(flowHigh, y(flowHigh)); flowAxis(flowLow, y(flowLow));
            if (Math.min(Math.abs(y(0) - y(flowHigh)), Math.abs(y(0) - y(flowLow))) >= 10) flowAxis(0, y(0));
            for (const [index, color] of FLOWS.map(([, color], k) => [k + 1, color])) clipped(areas.supply, () => data.forEach((part, i) => {
                if (!part) return;
                c.strokeStyle = color; c.lineWidth = 1.2; c.beginPath(); let on = false;
                for (const row of flowData[i]) {
                    const value = row[index];
                    if (value === 0) { on = false; continue; }
                    if (value == null) continue;
                    if (on) c.lineTo(x(i, row[0]), y(value)); else c.moveTo(x(i, row[0]), y(value));
                    on = true;
                }
                c.stroke(); c.lineWidth = 1;
            }));
            dotsAt(t => t.p, i => flowData[i], 3, y, areas.supply);
        } else empty(areas.supply);
        // 감지 지점(멀티 차트만, 2026-12-29): 전고 돌파 표가 이 종목을 처음 잡은 분(거래대금 돌파는 그 분봉의 시작)에 주황 세로 점선과 ▼ 표시
        const found = CHART ? overview.stocks.find(stock => stock.code === code)?.detected : null;
        if (found && Number.isFinite(found.minute)) {
            const di = Math.max(0, days.indexOf(overview.chart?.date || overview.sessionDay)), dx = x(di, found.minute) + (found.size > 1 ? found.size * perMinute / 2 : 0);
            if (seen(di, found.minute) && dx >= 0 && dx <= pw) {
                c.save(); c.strokeStyle = c.fillStyle = '#f59e0b'; c.lineWidth = 1; c.setLineDash([3, 2]);
                c.beginPath(); c.moveTo(Math.round(dx) + .5, 8); c.lineTo(Math.round(dx) + .5, plot); c.stroke(); c.setLineDash([]);
                c.beginPath(); c.moveTo(dx - 4, 1); c.lineTo(dx + 4, 1); c.lineTo(dx, 8); c.closePath(); c.fill();
                c.font = '10px sans-serif'; const label = hhmm(found.minute); c.textAlign = dx > pw - 34 ? 'right' : 'left';
                c.fillText(label, dx > pw - 34 ? dx - 6 : dx + 6, 9); c.restore();
            }
        }
        tile.drawn = true;
    }
    function idleText(stock) {
        const has = days.some(day => { const part = dataOf(stock.code, day); return part && (part.price.rows.length || part.strength.length || part.supply.length); });
        if (CHART) return has ? '' : '아직 기록 없음(전고 돌파 표를 조회하면 쌓입니다)';
        if (stock.registered) return has ? '' : '저장 자료 없음';
        return has ? '미등록 · 다른 카드에서 본 일부 자료' : '미등록 · 저장 자료 없음';
    }
    function lastPrice(code) {
        const part = dataOf(code, overview.sessionDay), row = part?.price.rows.at(-1);
        return row ? won(row.at(-1)) : '—';
    }
    const at = f => 'calc((100% - ' + AXIS + 'px) * ' + f + ')';
    // 끌고 있는 구간은 모든 칸에 같이 표시한다
    function showSelection() {
        for (const tile of tiles.values()) {
            const on = zoomDrag && Math.abs(zoomDrag.to - zoomDrag.from) > 0 && tile.visible;
            tile.selection.style.display = on ? 'block' : 'none';
            if (!on) continue;
            tile.selection.style.left = at(Math.min(zoomDrag.from, zoomDrag.to));
            tile.selection.style.width = at(Math.abs(zoomDrag.to - zoomDrag.from));
            tile.selection.classList.toggle('back', zoomDrag.to < zoomDrag.from);
        }
    }
    function setZoom(next) {
        zoom = next;
        for (const tile of tiles.values()) { tile.drawn = false; if (tile.visible) draw(tile); }
        showHover(); markState();
    }
    // 마우스 세로선: 모든 칸의 같은 날짜 · 시각. 겹친 선만 옮기고 차트는 다시 그리지 않는다.
    function showHover() {
        for (const tile of tiles.values()) {
            if (!tile.visible) continue;
            if (!hover) { tile.cross.style.display = 'none'; tile.info.textContent = tile.idle; continue; }
            const { i, m } = pointAt(positionAt(hover.f)), [from, to] = viewRange();
            tile.cross.style.display = 'block';
            tile.cross.style.left = at(Math.max(0, Math.min(1, (dayStart(i) + m - OPEN - from) / (to - from))));
            const part = barred(dataOf(tile.code, days[i])), time = days[i].slice(5) + ' ' + hhmm(m), key = CHART ? bucketOf(m) : m;
            const priceRow = rowAt(part?.price.rows, key), strengthRow = rowAt(part?.strength, key), supplyRow = rowAt(flowRows(part), key), amount = CHART || $('unit').value === 'amt';
            const amountRow = CHART ? rowAt(part?.amount, key) : null;
            // 체결강도 글자는 100 이상 빨강 · 미만 파랑, 수급 글자는 투자자별 색, 순서는 프 · 외 · 기
            const colored = (text, color) => { const node = element('span', '', text); node.style.color = color; return node; };
            const parts = [
                priceRow ? [won(priceRow.at(-1))] : null,
                amountRow ? ['대금 ' + money(amountRow[1] * 1000000)] : null,
                strengthRow ? [colored('강도 ' + strengthRow[1].toFixed(1), strengthRow[1] >= 100 ? '#dc2626' : '#2563eb')] : null,
                supplyRow ? [2, 0, 1].flatMap((k, order) => [order ? ' ' : '', colored(FLOWS[k][0] + ' ' + (amount ? (supplyRow[k + 1] == null ? '—' : money(supplyRow[k + 1])) : qty(supplyRow[k + 1])), FLOWS[k][1])]) : null
            ].filter(Boolean);
            tile.info.replaceChildren(time + ' · ', ...(parts.length ? parts.flatMap((part, k) => k ? [' · ', ...part] : part) : ['자료 없음']));
        }
    }
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const tile = tiles.get(entry.target);
            if (!tile) continue;
            tile.visible = entry.isIntersecting;
            if (tile.visible && !tile.drawn) draw(tile);
        }
        showHover();
    }, { rootMargin: '200px' });

    // ---- 칸 만들기
    const element = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
    const clearMarks = () => document.querySelectorAll('.before,.over').forEach(node => node.classList.remove('before', 'over'));
    const filterWord = () => $('filter').value.trim();
    const CUSTOM_GROUPS = [1, 2, 3, 4, 5].map(n => '그룹' + n);
    // 체결강도 범위(2026-12-09): 보고 있는 마지막 날의 가장 최근 값으로 고른다. 'ge100' = 100 이상, 'le50' = 50 이하. 값이 없는 종목은 빠진다.
    function strengthMatch(code) {
        const choice = $('strong').value;
        if (!choice) return true;
        const value = latestStrength(code), limit = Number(choice.slice(2));
        return value != null && (choice.startsWith('ge') ? value >= limit : value <= limit);
    }
    // 추세 필터(2026-12-09): 체결강도와 프로그램이 같은 방향으로 움직이는 종목만. 각 값을 최근 N개(분) 이동평균과 비교한다.
    // 한 분의 상태: 현재값 > 이평이고 이평이 1분 전보다 같거나 높으면 상승(+1), 현재값 < 이평이고 이평이 같거나 낮으면 하락(-1), 아니면 보합(0).
    // 'x봉 중 y회'(기본 5봉 중 3회)는 최근 x분 가운데 y분 이상이 같은 상태(상승이면 이평 위 · 상승, 하락이면 이평 아래 · 하락)일 때 인정한다. 연속이 아니어도 된다. 이평은 값이 3개(이평 2는 2개) 이상 있어야 하고(장 초반은 있는 만큼), 장중에 마지막 값이 10분 넘게 묵었으면 판단하지 않는다.
    const averageAt = (values, i, n) => { const part = values.slice(Math.max(0, i - n + 1), i + 1); return part.length >= Math.min(n, 3) ? part.reduce((a, b) => a + b, 0) / part.length : null; };
    function stateAt(values, i, n) {
        if (i < 1) return 0;
        const now = values[i], m1 = averageAt(values, i, n), m0 = averageAt(values, i - 1, n);
        if (m1 == null || m0 == null) return 0;
        return now > m1 && m1 >= m0 ? 1 : now < m1 && m1 <= m0 ? -1 : 0;
    }
    // 확인할 봉은 시계 기준(2026-12-11): 마지막 봉의 시각에서 '시작 간격'분씩 거슬러, 그 시각 값이 비었으면 그보다 앞의 가장 가까운 값.
    function checkAt(kept, from, minute) {
        while (from >= 0 && kept[from][0] > minute) from--;
        return from;
    }
    // 점(2026-12-12): 'x번 중 y회'를 채워 통과하면, 맞은 봉을 시간순으로 놓고 y번째(2회 조건이면 두 번째) 봉 하나에만 점을 남긴다(앞의 1 ~ y-1번째에는 찍지 않는다). 선마다.
    function passed(ok, found, hits, marks) {
        if (ok && marks) marks.push([...found].sort((a, b) => a - b)[hits - 1]);
        return ok;
    }
    function trendOf(rows, pick, n, step, bars, hits, dir, marks, until) {
        const kept = rows.filter(row => Number.isFinite(pick(row)) && (until == null || row[0] <= until)), values = kept.map(pick), last = values.length - 1;
        if (last < 0) return false;
        if (until == null && days.at(-1) === overview?.today && overview.live && overview.minute - kept[last][0] > 10) return false;
        let count = 0; const found = [];
        for (let j = 0, at = last; j < bars; j++) {
            at = checkAt(kept, at, kept[last][0] - j * step);
            if (at < 0) break;
            if (stateAt(values, at, n) === dir) { count++; found.push(kept[at][0]); }
        }
        return passed(count >= hits, found, hits, marks);
    }
    // B 방식(2026-12-11): 지금 봉과 '측정' 분 앞의 봉을 이은 선의 기울기. 이평은 쓰지 않는다.
    // 각도 = atan(세로 칸 수 / 가로 칸 수). 가로 1칸 = 1분, 세로 1칸 = 그 종목 그 선의 평소 1분 변화 크기(서버가 지난 6일 + 지금까지의 중앙값으로 계산).
    // 0°는 '조금이라도 올랐다(내렸다)'. 확인하는 봉은 마지막 봉부터 '확인 간격'씩 앞으로 간다.
    function slopeOf(rows, pick, cell, gap, angle, step, bars, hits, dir, marks, until) {
        const kept = rows.filter(row => Number.isFinite(pick(row)) && (until == null || row[0] <= until)), last = kept.length - 1;
        if (last < 0 || !(cell > 0)) return false;
        if (until == null && days.at(-1) === overview?.today && overview.live && overview.minute - kept[last][0] > 10) return false;
        let count = 0; const found = [];
        for (let j = 0, at = last; j < bars; j++) {
            at = checkAt(kept, at, kept[last][0] - j * step);
            if (at <= 0) break;
            const limit = kept[at][0] - gap;
            let from = at - 1;
            while (from >= 0 && kept[from][0] > limit) from--;
            if (from < 0) continue; // 측정 길이만큼 앞의 값이 아직 없다
            const degrees = Math.atan((pick(kept[at]) - pick(kept[from])) / cell / (kept[at][0] - kept[from][0])) * 180 / Math.PI * dir;
            if (angle ? degrees >= angle : degrees > 0) { count++; found.push(kept[at][0]); }
        }
        return passed(count >= hits, found, hits, marks);
    }
    // C 방식(2026-12-13): 값 범위 대비 기울기. 세로 1칸 대신 그 선이 놓인 화면 세로축의 값 범위(축 높이)를 쓴다.
    // 기울기 = (측정 길이 동안 변한 값 ÷ 분) ÷ 축 높이 × 100(%/분). 창 크기 · 높이 · 열 수 · 축 선택과 무관하다(값 범위로 잰다).
    // 축 높이: 체결강도는 값 + 100, 수급은 프로그램 · 외국인 · 기관 + 0(수량). 장중에는 오늘 축이 더 자랄 것을 지난날 곡선 g로 추정해 섞는다.
    function slopeAxis(rows, pick, span, gap, rate, step, bars, hits, dir, marks, until) {
        const kept = rows.filter(row => Number.isFinite(pick(row)) && (until == null || row[0] <= until)), last = kept.length - 1;
        if (last < 0 || !(span > 0)) return false;
        if (until == null && days.at(-1) === overview?.today && overview.live && overview.minute - kept[last][0] > 10) return false;
        let count = 0; const found = [];
        for (let j = 0, at = last; j < bars; j++) {
            at = checkAt(kept, at, kept[last][0] - j * step);
            if (at <= 0) break;
            const limit = kept[at][0] - gap;
            let from = at - 1;
            while (from >= 0 && kept[from][0] > limit) from--;
            if (from < 0) continue;
            const percent = (pick(kept[at]) - pick(kept[from])) / (kept[at][0] - kept[from][0]) / span * 100 * dir;
            if (rate ? percent >= rate : percent > 0) { count++; found.push(kept[at][0]); }
        }
        return passed(count >= hits, found, hits, marks);
    }
    function growth(kind, minute) {
        const list = curve?.[kind];
        if (!list) return 1;
        const value = list[Math.max(0, Math.min(list.length - 1, Math.floor((minute - OPEN) / 10)))];
        return value > 0 ? Math.min(1, value) : 1;
    }
    function axisSpan(part, kind, live) {
        let lo = kind === 's' ? 100 : 0, hi = lo, last = 0;
        const take = (value, minute) => { if (Number.isFinite(value) && value !== 0) { if (value < lo) lo = value; if (value > hi) hi = value; if (minute > last) last = minute; } };
        if (kind === 's') for (const row of part.strength) take(row[1], row[0]);
        else for (const row of part.supply || []) for (const k of [1, 2, 3]) take(row[k], row[0]);
        const sofar = hi - lo;
        if (!(sofar > 0)) return null;
        if (!live) return sofar;
        const g = growth(kind, last), past = part.axis?.[kind];
        return past ? sofar + (1 - g) * past : sofar / Math.max(g, 0.2);
    }
    // 조건을 만족한 시점(2026-12-12): 'x봉 중 y회'에서 인정된 봉의 분을 체결강도 · 프로그램별로 모아 준다. 둘 다 통과해야 값이 있고 아니면 null.
    const hitCache = new WeakMap(); // 지난 시점까지 계산은 무거워서 자료와 설정이 같으면 다시 하지 않는다
    function trendHits(code, past, day = days.at(-1)) {
        const mode = $('trend').value;
        if (mode === 'all') return { s: [], p: [], both: false };
        const part = dataOf(code, day);
        if (!part) return null;
        const isLast = day === days.at(-1); // 더 불러온 지난날은 마지막 값이 묵었는지 보지 않는다
        const cacheKey = past && [mode, $('method').value, $('bars').value, $('hits').value, $('step').value, $('gap').value, $('angleS').value, $('angleP').value, $('rateS').value, $('rateP').value, $('maS').value, $('maP').value, JSON.stringify(part.axis), curve && curve.s?.[20], curve && curve.p?.[20], part.strength.length, part.strength.at(-1)?.[0], part.supply?.length, part.supply?.at(-1)?.[0], part.cell?.s, part.cell?.p, isLast ? overview?.minute : '', isLast && overview?.live].join('|');
        if (past && hitCache.get(part)?.key === cacheKey) return hitCache.get(part).value;
        const bars = +$('bars').value, hits = +$('hits').value, dir = mode === 'up' ? 1 : -1;
        const step = +$('step').value, gap = +$('gap').value, program = row => row[3] || NaN; // 0은 화면처럼 빈 값
        const live = isLast && day === overview?.today && !!overview?.live; // 장중의 오늘만 축을 추정한다
        const spans = $('method').value === 'C' ? { s: axisSpan(part, 's', live), p: axisSpan(part, 'p', live) } : null;
        const runS = (s, until) => $('method').value === 'C'
            ? slopeAxis(part.strength, row => row[1], spans.s, gap, +$('rateS').value, step, bars, hits, dir, s, until)
            : $('method').value === 'B'
            ? slopeOf(part.strength, row => row[1], part.cell?.s, gap, +$('angleS').value, step, bars, hits, dir, s, until)
            : trendOf(part.strength, row => row[1], +$('maS').value, step, bars, hits, dir, s, until);
        const runP = (p, until) => $('method').value === 'C'
            ? slopeAxis(part.supply || [], program, spans.p, gap, +$('rateP').value, step, bars, hits, dir, p, until)
            : $('method').value === 'B'
            ? slopeOf(part.supply || [], program, part.cell?.p, gap, +$('angleP').value, step, bars, hits, dir, p, until)
            : trendOf(part.supply || [], row => row[3], +$('maP').value, step, bars, hits, dir, p, until);
        // 종목을 보여 줄지는 두 선이 같은 시각에 모두 통과해야 하지만(both), 점은 선마다 자기 조건을 통과한 시점에 찍는다(2026-12-18 사용자 결정).
        // 통과하지 못한 선이 임시로 받은 봉은 버린다.
        const check = until => { const a = [], b = [], okS = runS(a, until), okP = runP(b, until); return { s: okS ? a : [], p: okP ? b : [], both: okS && okP }; };
        const now = check(isLast ? undefined : 1e9);
        if (!now.both && !past) return null;
        if (!past) return { s: now.s, p: now.p, both: true };
        // 지난 시점까지(2026-12-12): 그 분을 마지막 봉으로 보았을 때 통과한 선의 인정 봉도 점으로 남긴다
        const s = new Set(now.s), p = new Set(now.p);
        let both = now.both;
        for (const row of part.strength) { const r = check(row[0]); r.s.forEach(m => s.add(m)); r.p.forEach(m => p.add(m)); both = both || r.both; }
        const value = { s: [...s], p: [...p], both };
        hitCache.set(part, { key: cacheKey, value });
        return value;
    }
    // 과거 날짜(2027-01-02, '과거' 체크를 없앰): 오늘(직전 장) 하루만 볼 때는 마지막 값이 조건을 만족한 종목만(장중에는 지금 만족하는 종목만), 달력이나 더 불러오기로 과거 날을 보면 그날들 중 하루라도 두 선이 같은 시각에 함께 조건을 만족한 시점이 있던 종목만 보인다. 점은 어느 쪽이든 조건을 만족한 시점마다 찍힌다.
    const sessionOnly = () => days.length === 1 && days[0] === overview?.sessionDay;
    const trendMatch = code => $('trend').value !== 'all' && !sessionOnly() ? days.some(day => { const hit = trendHits(code, true, day); return !!hit && hit.both; }) : !!trendHits(code);
    // 추세 필터를 켜면 체결강도 범위는 전체로 잠그고, 끄면 고른 범위로 돌려 놓는다(고른 값은 strongChoice에 남는다).
    let strongChoice = '';
    // 횟수는 봉 수를 넘을 수 없다: 봉 수보다 큰 횟수 선택지는 막고, 이미 골라 둔 값이 넘으면 봉 수로 낮춘다
    function limitHits() {
        const bars = +$('bars').value;
        for (const option of $('hits').options) option.disabled = +option.value > bars;
        if (+$('hits').value > bars) $('hits').value = String(bars);
    }
    function syncTrend() {
        const mode = $('trend').value, on = mode !== 'all';
        for (const id of ['method', 'maS', 'maP', 'gap', 'angleS', 'angleP', 'rateS', 'rateP', 'step', 'bars', 'hits']) $(id).disabled = !on;
        // 방식에 맞는 조건만 보인다. 동반 하락의 B는 '−각도 이하', C는 '−% 이하'.
        const method = $('method').value, down = mode === 'down';
        document.querySelector('.trend .ma').hidden = method !== 'A';
        document.querySelector('.trend .slope').hidden = method === 'A';
        document.querySelector('.trend .ang').hidden = method !== 'B';
        document.querySelector('.trend .rate').hidden = method !== 'C';
        for (const id of ['angleS', 'angleP']) for (const option of $(id).options) option.textContent = (down && option.value !== '0' ? '−' : '') + option.value + '°';
        for (const id of ['rateS', 'rateP']) for (const option of $(id).options) option.textContent = (down && option.value !== '0' ? '−' : '') + option.value + '%';
        $('angleWord').textContent = $('rateWord').textContent = down ? '이하' : '이상';
        $('strong').disabled = on; $('strong').value = on ? '' : strongChoice;
    }
    const filtering = () => !!(filterWord() || $('strong').value || $('trend').value !== 'all'); // 일부만 보일 때는 순서 · 테마를 끌어 옮기지 않는다
    // 종목 카드의 테마 선택(등록 종목 탭 · 멀티 차트 공용): 고르는 값은 테마 '단어'다(2026-12-12). 고른 단어를 그 종목 테마의 맨 앞으로 옮기고 나머지 단어는 그대로 둔다. 칸에 보이는 값은 이 종목이 묶인 묶음 이름.
    // 임의 종목을 묶는 그룹1~5는 쓰는 종목이 없어도 늘 고를 수 있다(2026-12-09). apply(theme): 바뀐 테마 전체 글자를 저장하는 쪽.
    function themeSelect(stock, apply) {
        const select = element('select'); select.title = '테마 선택';
        // 보이는 종목의 테마가 먼저, 그다음 테마 버튼 등으로 등록된 나머지 모든 테마(2026-12-28 사용자 지시)
        const used = [...new Set([...overview.stocks.flatMap(item => wordsOf(item.theme)), ...(overview.themeWords || [])])].filter(name => !CUSTOM_GROUPS.includes(name)), current = groupNamer(overview.stocks)(stock);
        for (const word of [...used, ...CUSTOM_GROUPS, '']) select.add(new Option(word || '테마 없음', word, false, word === current));
        select.add(new Option('＋ 새 테마…', '__new'));
        select.addEventListener('change', () => {
            let word = select.value;
            if (word === '__new') { word = (prompt('새 테마 이름(60자까지)') || '').trim().slice(0, 60).replace(/[,，]/g, ' ').trim(); if (!word) { select.value = current; return; } }
            apply(word ? [word, ...wordsOf(stock.theme).filter(other => other !== word)].join(', ').slice(0, 60) : '');
        });
        select.addEventListener('change', () => select.blur());
        return select;
    }
    function makeTile(stock) {
        const el = element('div', 'tile'), head = element('div', 'th'), info = element('div', 'info'), plot = element('div', 'plot');
        const canvas = element('canvas'), cross = element('div', 'cross'), selection = element('div', 'selection');
        el.dataset.code = stock.code;
        if (CHART && stock.dropped) { el.classList.add('dropped'); el.dataset.dropped = '1'; } // 오늘 잡혔다가 지금은 전고 돌파 조건에서 빠진 종목(2026-12-30): 표와 같이 흐리게
        head.title = (stock.name || stock.code) + ' (' + stock.code + ')' + (CHART && stock.dropped ? ' · 오늘 잡혔다가 지금은 조건에서 빠짐' : ''); // 머리줄 어디에 올려도 종목명이 뜨게(2026-12-30). 버튼 · 선택 상자는 제 설명이 우선한다
        // 새로 잡힌 종목(2026-12-29): 서버가 판정해 보낸 stock.alert만 깜박인다. 눌러서 확인하면 서버에 알려 전고 돌파 표도 같이 멈춘다.
        if (CHART && stock.alert) {
            el.classList.add('alert-new');
            el.addEventListener('pointerdown', () => { stock.alert = false; el.classList.remove('alert-new'); void request('/api/multi-tracking/chart-alert-ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: stock.code }) }).catch(() => {}); });
        }
        if (CHART) { /* 멀티 차트: 끌어서 옮기는 손잡이 · 순번 없음 */ }
        else if (tab === 'reg') head.append(Object.assign(element('span', 'grip', '⠿'), { title: '끌어서 이동' }));
        else head.append(Object.assign(element('span', 'no', stock.no), { title: '순번' }));
        if (stock.market === 'K' || stock.market === 'Q') head.append(Object.assign(element('span', 'mk ' + stock.market.toLowerCase(), stock.market), { title: stock.market === 'K' ? '코스피' : '코스닥' }));
        const nameEl = element('span', 'name', stock.name || stock.code); nameEl.title = head.title; // 카드 폭이 좁아 이름이 잘리면 마우스를 올려 전체를 본다(2026-12-28 사용자 요청)
        head.append(nameEl); // 현재가는 종목명 옆이 아니라 아래 한 줄 정보(info)에 둔다(2026-12-30): 옆에 두면 카드 폭이 좁을 때 종목명이 잘렸다
        if (CHART) {
            head.append(themeSelect(stock, theme => void setChartTheme(stock.code, theme))); // 멀티 트래킹 카드와 같은 테마 선택(표 · 순위 · 수급 창이 쓰는 종목 테마를 바꾼다)
            if (stock.manual) head.append(Object.assign(element('span', 'keep', '직접'), { title: '직접 넣은 종목' }));
            const hide = Object.assign(element('button', 'hide', '숨김'), { type: 'button', title: stock.manual ? '이 종목을 목록에서 뺍니다' : '숨깁니다(전고 돌파 표에서도 숨겨집니다)' });
            hide.addEventListener('click', event => { event.stopPropagation(); void hideStock(stock); });
            head.append(hide);
        } else if (tab === 'reg') {
            if (stock.keep) head.append(element('span', 'keep', '계속'));
            head.append(themeSelect(stock, theme => void move(stock.code, theme, null)));
        } else {
            const tail = element('span', 'tail'), rank = n => n == null ? '—' : n + '위';
            tail.append(element('span', 'badge', '대금 ' + rank(stock.turnover) + ' · 조회 ' + rank(stock.views)), ' ', element('span', 'badge', stock.registered ? '등록' : '미등록'));
            head.append(tail);
        }
        const pin = element('button', 'pin'); pin.type = 'button';
        const paintPin = () => { const on = pins.has(stock.code); pin.setAttribute('aria-pressed', String(on)); pin.setAttribute('aria-label', on ? '고정 해제' : '고정'); pin.title = on ? '고정됨 · 체결강도 · 추세 조건에 걸려도 늘 보임(찾기는 제외, 누르면 해제)' : '고정 · 체결강도 · 추세 조건에 걸려도 이 종목은 늘 보임(찾기는 제외)'; pin.innerHTML = PIN_SVG(on); };
        pin.addEventListener('click', event => {
            event.stopPropagation();
            if (pins.has(stock.code)) pins.delete(stock.code); else pins.add(stock.code);
            remember('pins', [...pins].slice(-100).join(','));
            paintPin(); hover = null; paint();
        });
        paintPin(); head.append(pin); // 머리줄 맨 오른쪽(좁은 칸에서 줄이 넘어가면 둘째 줄 오른쪽 끝)
        plot.append(canvas, selection, cross);
        el.append(head, info, plot);
        const tile = { code: stock.code, stock, el, canvas, cross, selection, info, idle: '', drawn: false, visible: false };
        const fraction = event => { const box = plot.getBoundingClientRect(); return Math.max(0, Math.min(.99999, (event.clientX - box.left) / (box.width - AXIS))); };
        plot.addEventListener('pointermove', event => {
            hover = { f: fraction(event) }; showHover();
            if (zoomDrag?.plot === plot) { zoomDrag.to = hover.f; showSelection(); }
        });
        plot.addEventListener('pointerleave', () => { if (!zoomDrag) { hover = null; showHover(); } });
        // 끌어서 확대(오른쪽으로) · 전체 보기(왼쪽으로). 다른 차트 카드와 같은 방식이다.
        plot.addEventListener('pointerdown', event => {
            const box = plot.getBoundingClientRect();
            if (event.button !== 0 || event.clientX - box.left > box.width - AXIS) return;
            event.preventDefault();
            zoomDrag = { plot, from: fraction(event), to: fraction(event), x: event.clientX };
            plot.setPointerCapture(event.pointerId);
        });
        plot.addEventListener('pointerup', event => {
            if (zoomDrag?.plot !== plot) return;
            const done = zoomDrag, moved = event.clientX - done.x; done.to = fraction(event);
            zoomDrag = null; showSelection();
            if (Math.abs(moved) <= 8) return;
            if (moved < 0) { setZoom(null); return; }
            const total = viewTotal(), from = Math.floor(positionAt(done.from)), width = Math.max(MIN_ZOOM, Math.ceil(positionAt(done.to)) - from);
            const start = Math.max(0, Math.min(from, total - width));
            setZoom([start, Math.min(total, start + width)]);
        });
        const cancel = () => { if (zoomDrag?.plot === plot) { zoomDrag = null; showSelection(); } };
        plot.addEventListener('pointercancel', cancel);
        plot.addEventListener('lostpointercapture', cancel);
        plot.addEventListener('dblclick', () => setZoom(null));
        if (tab === 'reg' && !filtering() && !CHART) {
            const grip = head.querySelector('.grip');
            grip.addEventListener('mousedown', () => { el.draggable = true; });
            grip.addEventListener('mouseup', () => { el.draggable = false; });
            el.addEventListener('dragstart', event => { dragging = stock.code; el.classList.add('dragging'); event.dataTransfer.setData('text/plain', stock.code); event.dataTransfer.effectAllowed = 'move'; });
            el.addEventListener('dragend', () => { dragging = null; el.draggable = false; el.classList.remove('dragging'); clearMarks(); paint(); });
            el.addEventListener('dragover', event => { if (!dragging || dragging === stock.code) return; event.preventDefault(); event.stopPropagation(); clearMarks(); el.classList.add('before'); });
            el.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); if (dragging && dragging !== stock.code) dropOn(dragging, groupNamer(overview.stocks)(stock), stock.code); });
        }
        tiles.set(el, tile);
        return el;
    }
    // 끌어 놓기: 같은 묶음이면 순서만 바꾼다. 다른 묶음이면 테마를 그 묶음 이름으로 바꾸되, 여러 단어 테마명은 지워지므로 먼저 묻는다.
    function dropOn(code, group, before) {
        const moved = overview.stocks.find(stock => stock.code === code);
        dragging = null;
        if (!moved) return;
        if (groupNamer(overview.stocks)(moved) === group) { void move(code, moved.theme, before); return; }
        setTimeout(() => { // 끌기가 끝난 뒤에 묻는다
            if (wordsOf(moved.theme).length > 1 && !confirm(moved.name + "의 테마 '" + moved.theme + "'를 '" + (group || '테마 없음') + "'(으)로 바꿀까요?")) { paint(); return; }
            void move(code, group, before);
        });
    }
    // before가 있으면 그 종목 앞에, 없으면 그 테마 묶음의 맨 뒤에. 저장하는 순서는 묶음이 흩어지지 않게 화면 순서 그대로다.
    async function move(code, theme, before) {
        const list = overview.stocks.map(stock => ({ ...stock })), moved = list.find(stock => stock.code === code);
        if (!moved) return;
        const before0 = groupOrder(list, groupNamer(list)); // 옮기기 전 묶음 순서를 지킨다
        const changed = moved.theme !== theme;
        const rest = list.filter(stock => stock.code !== code);
        moved.theme = theme;
        const nameOf = groupNamer(list), target = nameOf(moved);
        const names = [...new Set([...before0.filter(Boolean), ...groupOrder(list, nameOf).filter(Boolean)]), ''];
        const order = names.flatMap(name => {
            const members = rest.filter(stock => nameOf(stock) === name);
            if (name === target) {
                const at = before ? members.findIndex(stock => stock.code === before) : -1;
                members.splice(at < 0 ? members.length : at, 0, moved);
            }
            return members;
        });
        dragging = null;
        try {
            const next = await request('/api/multi-tracking/arrange', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ revision: overview.revision, order: order.map(stock => stock.code), themes: { [code]: theme } }) });
            overview = next; say(''); paint();
            toast(moved.name + (changed ? ' → ' + (theme || '테마 없음') : ' 순서를 옮겼습니다'));
        } catch (error) {
            toast(error.message);
            structureKey = ''; // 선택 상자를 서버 값으로 되돌린다
            await reload('view');
        }
    }

    // 열 수(2026-12-09): 등록 종목 탭에서는 지금 보이는 테마 묶음(테마 없음 포함) 중 종목이 가장 많은 묶음의 수까지만 고를 수 있다.
    // 고른 값은 그대로 기억하고, 묶음보다 크면 묶음 크기로 줄여 보여 준다. 반환: 화면의 열 수가 바뀌었는지
    const COLUMNS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12];
    function fitCols(shown = overview?.stocks) {
        let max = COLUMNS.at(-1);
        // 멀티 차트도 멀티 트래킹과 같은 규칙이다(2026-12-28 사용자 지시): 종목이 가장 많은 묶음의 수까지만 고른다.
        if (tab === 'reg' && overview && shown?.length) {
            const nameOf = groupNamer(overview.stocks), sizes = new Map();
            for (const stock of shown) sizes.set(nameOf(stock), (sizes.get(nameOf(stock)) || 0) + 1);
            max = Math.min(max, Math.max(...sizes.values()));
        }
        const list = [...new Set([...COLUMNS.filter(n => n <= max), max])], select = $('cols'), before = select.value;
        if ([...select.options].map(option => option.value).join() !== list.join()) select.replaceChildren(...list.map(n => new Option(String(n))));
        const wanted = Number(localStorage.getItem(PREF + 'cols')) || 4;
        select.value = String(list.filter(n => n <= wanted).at(-1) || list[0]);
        return select.value !== before;
    }
    // ---- 앱 창 폭 맞춤(2026-12-10): 거르면 열 수를 줄이고 창 폭을 줄여 카드 크기를 그대로 두며, 풀면 창 폭을 되돌린다. 사용자가 창을 직접 조절하면 그 크기를 새 기준으로 삼는다.
    let baseTile = 0, lastOuter = 0, lastSelected = 0, autoUntil = 0, corrections = 0;
    const nativeWindow = () => !!window.chrome?.webview;
    const CARD = PREF + 'card'; // 이 PC에만 남기는 '열 수,카드 폭'(거른 채 다시 열 때 쓴다)
    const savedCard = selected => { const [cols, width] = (localStorage.getItem(CARD) || '').split(',').map(Number); return cols === selected && width > 0 ? width : 0; };
    function effectiveCols() {
        const selected = Number($('cols').value);
        if (!nativeWindow() || !filtering()) return selected;
        // 조건에는 안 맞지만 핀으로 보이는 종목이 하나라도 있으면 열 수를 줄이지 않고 고른 열 수 그대로 둔다(2026-12-28 사용자 결정: 핀 종목이 많은 묶음이 1열로 쌓이던 것을 고침).
        // 핀을 더 추가해도 이미 고른 열 수이므로 열 수와 창 폭은 더 바뀌지 않는다(2026-12-24 요청). 첫 핀을 추가할 때만 창이 원래 폭으로 돌아온다.
        if ([...main.querySelectorAll('.tile')].some(tile => pins.has(tile.dataset.code) && !(strengthMatch(tile.dataset.code) && trendMatch(tile.dataset.code)))) return selected;
        const biggest = Math.max(0, ...[...main.querySelectorAll('.group')].map(group => group.querySelectorAll('.tile').length));
        return biggest ? Math.min(selected, biggest) : selected;
    }
    let capturing = false; // PNG를 찍는 동안은 앱이 화면을 임시로 키워 스크롤바가 사라지므로 창 폭 맞춤을 멈춘다(안 그러면 창이 스크롤바 폭만큼 줄었다)
    function fitWindow(cols) {
        if (!nativeWindow() || !baseTile || capturing || Date.now() < autoUntil) return;
        const delta = Math.round(34 + cols * baseTile + 6 * (cols - 1) - main.clientWidth);
        if (Math.abs(delta) < 4) { corrections = 0; return; }
        autoUntil = Date.now() + 1500;
        window.chrome.webview.postMessage('resize-window:' + delta + ',0,' + innerWidth + ',' + innerHeight);
    }
    addEventListener('rank-native-resize-complete', () => {
        autoUntil = 0;
        requestAnimationFrame(() => { lastOuter = innerWidth; if (corrections++ < 2) fitWindow(effectiveCols()); }); // 스크롤바가 생기거나 없어져 남은 차이는 한두 번 더 맞춘다
    });
    function layout() {
        // 카드 크기는 창 폭과 고른 열 수로만 정한다. 거르거나 묶음의 종목 수가 달라도 바뀌지 않는다(2026-12-10 사용자 결정).
        // 앱 창에서 거르면 열 수를 보이는 가장 큰 묶음의 종목 수까지 줄이고 창 폭도 그만큼 줄여 카드 크기를 지킨다(아래 fitWindow). 브라우저 탭은 창 크기를 못 바꾸므로 열 수를 그대로 둔다.
        const selected = Number($('cols').value), cols = effectiveCols(), width = main.clientWidth, outer = innerWidth;
        const tileFor = count => (width - 16 - 18 - 6 * (count - 1)) / count;
        // 카드 폭(baseTile)의 기준은 늘 '고른 열 수'다. 거르느라 줄인 열 수로 정하면 넓은 창에서 카드 두세 장이 화면을 채웠다(2026-12-14).
        const narrowed = nativeWindow() && filtering(); // 앱 창에서 거르는 중
        let resized = false; // 거르는 중에 사용자가 창 크기를 바꿔 부른 것
        if (!capturing && !(Date.now() < autoUntil) && (!baseTile || outer !== lastOuter || selected !== lastSelected)) {
            if (!narrowed) baseTile = tileFor(selected);
            else if (!baseTile) { const saved = savedCard(selected); baseTile = saved ? Math.min(saved, tileFor(cols)) : tileFor(selected); } // 거른 채 다시 열기
            else if (selected !== lastSelected) baseTile = (lastSelected * (baseTile + 6) - selected * 6) / selected; // 전체 폭은 그대로, 열 수만 바꾼 것
            else { resized = true; baseTile = outer > lastOuter ? Math.max(baseTile, tileFor(selected)) : Math.min(baseTile, tileFor(cols)); } // 키우면 고른 열 수의 크기까지만, 줄이면 안 들어갈 때만 줄인다
            localStorage.setItem(CARD, selected + ',' + baseTile);
        }
        lastOuter = outer; lastSelected = selected;
        main.style.setProperty('--cols', cols);
        // 카드 폭은 열 수로만 정한다(묶음 테두리 5px×2 + 안쪽 여백 4px×2 = 18px, 카드 사이 6px). 묶음 폭은 카드 n장이 딱 들어가는 폭이라 종목이 적어도 카드 크기가 같다(2026-12-10).
        const frame = 18, gap = 6, tile = narrowed ? Math.min(baseTile, tileFor(cols)) : tileFor(cols);
        // 묶음 폭은 종목 수만큼(열 수까지). 열이 남아도 다른 테마는 다음 줄에서 시작한다(CSS .groups).
        main.querySelectorAll('.group').forEach(group => {
            const n = Math.min(cols, Number(group.dataset.count));
            group.style.setProperty('--cols', n);
            group.style.width = (n === cols && !narrowed ? main.clientWidth - 16 : Math.floor(tile * n + gap * (n - 1) + frame)) + 'px';
        });
        if (!resized) fitWindow(cols); // 사용자가 방금 정한 창 크기는 되돌리지 않는다(다음에 목록이 바뀌면 다시 맞춘다)
    }
    function build(stocks) {
        const y = scrollY;
        observer.disconnect(); tiles.clear(); main.textContent = ''; zoomDrag = null;
        if (!stocks.length) main.append(element('div', 'empty', CHART && overview?.chart?.message ? overview.chart.message : $('trend').value !== 'all' ? '추세 조건에 맞는 종목이 없습니다.' : $('strong').value ? '체결강도 조건에 맞는 종목이 없습니다.' : filterWord() ? '찾은 종목이 없습니다.' : tab === 'rank' ? '메인 화면이 받은 순위가 아직 없습니다. 메인 화면의 트레이딩 탭에서 순위를 조회하세요.' : '종목추가에 등록한 종목이 없습니다.'));
        else if (tab === 'rank') {
            const box = element('div', 'groups');
            for (const kind of rankKinds()) {
                const list = stocks.filter(stock => stock.list === kind);
                const group = element('section', 'group'), title = element('h2'), grid = element('div', 'grid');
                group.dataset.rank = kind; group.dataset.count = 99; group.style.setProperty('--c', RANKS[kind].color); // 순위 묶음은 늘 전체 폭
                title.append(element('span', '', RANKS[kind].title), element('span', 'note', list.length ? list.length + '종목' : $('strong').value || $('trend').value !== 'all' ? '조건에 맞는 종목 없음' : filterWord() ? '찾은 종목 없음' : '아직 받은 순위가 없습니다'));
                list.forEach(stock => grid.append(makeTile(stock)));
                group.append(title, grid);
                box.append(group);
            }
            main.append(box);
        }
        else {
            const box = element('div', 'groups');
            const groups = groupsOf(stocks);
            separateColors(groups.map(item => item.theme));
            for (const { theme, list } of groups) {
                const group = element('section', 'group'), title = element('h2'), grid = element('div', 'grid');
                group.dataset.count = list.length; group.style.setProperty('--c', colorOf(theme));
                title.append(element('span', '', theme || '테마 없음'), element('span', 'note', list.length + '종목'));
                list.forEach(stock => grid.append(makeTile(stock)));
                group.append(title, grid);
                if (!filtering() && !CHART) {
                    group.addEventListener('dragover', event => { if (!dragging) return; event.preventDefault(); clearMarks(); group.classList.add('over'); });
                    group.addEventListener('drop', event => { event.preventDefault(); if (dragging) dropOn(dragging, theme, null); });
                }
                box.append(group);
            }
            main.append(box);
        }
        layout();
        for (const el of tiles.keys()) observer.observe(el);
        scrollTo(0, y);
    }
    // 수동 추가(2026-12-24): 체결강도 범위 · 추세로 걸러져 안 보이는 종목을 직접 골라 고정(핀)한다. 거르는 중에만 보인다.
    let addPinKey = '';
    function refreshAddPin(hidden) {
        if (CHART) return;
        const box = $('addPinBox'), on = $('trend').value !== 'all' || !!$('strong').value;
        box.hidden = !on;
        if (!on) { addPinKey = ''; return; }
        const key = hidden.map(stock => stock.code + (stock.name || '')).join();
        if (key === addPinKey) return;
        addPinKey = key;
        pinCandidates = hidden; if (!menu().hidden) showPinMenu();
    }
    // 핀 수동 추가의 자동완성(2026-12-28): 기본 자동완성(datalist)은 앱 창에서 뜨지 않아, 멀티 차트와 같은 직접 그린 상자(아래 menuItems · drawMenu)를 쓴다.
    // 걸러진 종목 안에서 이름 · 코드 · 테마의 일부로 거르며 서버를 부르지 않는다.
    let pinCandidates = [];
    function showPinMenu() {
        const text = $('addPin').value.trim(), word = (window.StockSuggest ? window.StockSuggest.query(text) : text).toLowerCase(); // 한글을 치는 중인 글자는 거르는 말에서 뺀다(조합 중에 목록이 비지 않게)
        menuItems = pinCandidates.filter(stock => !word || (stock.name || '').toLowerCase().includes(word) || stock.code.toLowerCase().includes(word) || (stock.theme || '').toLowerCase().includes(word)).slice(0, 60);
        menuText = text; menuActive = menuItems.length ? 0 : -1;
        drawMenu('걸러진 종목 중에 없습니다');
    }
    function pinStock(stock) {
        if (pins.has(stock.code)) { toast((stock.name || stock.code) + '은(는) 이미 고정되어 있습니다.'); return; }
        pins.add(stock.code); remember('pins', [...pins].slice(-100).join(','));
        toast((stock.name || stock.code) + ' 고정: 조건과 상관없이 보입니다(칸의 핀을 누르면 해제).'); hover = null; paint();
    }
    function pickPin(stock) { $('addPin').value = ''; closeMenu(); if (overview) pinStock(stock); }
    // 멀티 차트의 수동 종목 입력: 아무 종목이나 이름 · 코드로 찾아 목록에 직접 넣는다(오늘 하루만 · 같은 날의 표와 같은 상태).
    // 목록 상자는 직접 그린다(2026-12-28): 앱 창(WebView2)의 기본 자동완성 목록(datalist)은 안 뜨거나 크기가 흔들렸다. 입력칸 바로 아래에 겹쳐 뜨는 상자라 화면 배치와 창 크기에 영향이 없다.
    //   멀티 차트의 종목 직접 입력은 수급 "종목 추가"와 같은 자동완성(stock-suggest.js)을 쓴다. 멀티 트래킹의 핀 수동 추가는 걸러진 종목 안에서만 고르는 위 menu 함수들을 쓴다.
    let menuItems = [], menuActive = -1, menuText = '';
    const menu = () => $('addPinMenu');
    function closeMenu() { menuItems = []; menuActive = -1; menuText = ''; if (menu()) { menu().hidden = true; menu().replaceChildren(); } }
    function drawMenu(note) {
        const box = menu(); if (!box) return;
        box.replaceChildren(...(menuItems.length ? menuItems.map((stock, index) => {
            const row = element('div', 'opt' + (index === menuActive ? ' on' : ''), stock.name || stock.code);
            row.setAttribute('role', 'option'); row.dataset.index = index;
            row.append(element('span', 'code', stock.code));
            return row;
        }) : [element('div', 'none', note || '찾는 중…')]));
        box.hidden = false;
        box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    }
    async function addManual(text) {
        const code = (text.match(/\(([0-9A-Za-z]{6})\)\s*$/) || [])[1] || (/^[0-9A-Za-z]{6}$/.test(text) ? text : '');
        let name = text.replace(/\s*\([0-9A-Za-z]{6}\)\s*$/, '');
        try {
            let found = null;
            if (!code) { // 이름만 쳤으면 정확히 한 종목일 때만 넣는다
                const list = (await request('/api/multi-tracking/stock-search?' + new URLSearchParams({ q: text }))).stocks.filter(stock => stock.name === text);
                if (list.length !== 1) { toast(list.length ? '같은 이름의 종목이 여럿입니다. 목록에서 골라 주세요.' : '찾을 수 없는 종목입니다. 목록에서 골라 주세요.'); return; }
                found = list[0];
            }
            await request('/api/multi-tracking/chart-manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: found?.code || code, name: found?.name || name }) });
            toast((found?.name || name || code) + ' 종목을 넣었습니다.'); void reload('view');
        } catch (error) { toast(error.message); }
    }
    async function setChartTheme(code, theme) {
        try { await request('/api/multi-tracking/chart-theme', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, theme }) }); void reload('view'); }
        catch (error) { toast(error.message); structureKey = ''; void reload('view'); } // 못 바꿨으면 선택 상자를 서버 값으로 되돌린다
    }
    async function hideStock(stock) {
        try {
            if (stock.manual) await request('/api/multi-tracking/chart-manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: stock.code, remove: true }) });
            else await request('/api/multi-tracking/chart-hide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: stock.code }) });
            toast((stock.name || stock.code) + (stock.manual ? ' 종목을 뺐습니다.' : ' 종목을 숨겼습니다.')); void reload('view');
        } catch (error) { toast(error.message); }
    }
    // 달력(2026-12-27): 전고 돌파 표와 같은 날짜를 본다. 어느 쪽에서 고르든 서버의 같은 상태를 바꾸고 3초마다 서로 맞춘다.
    function syncChartDate() {
        const chart = overview?.chart, input = $('chartDate');
        if (!chart || !input) return;
        chartRev = chart.rev; input.value = chart.date || ''; input.max = overview.today;
        const button = $('chartDateBtn'); // 날짜를 골라도 그림은 남기고 아래에 날짜를 작게 붙인다(2027-01-02, 전고 돌파 표와 같게)
        button.replaceChildren('📅', ...(chart.date ? [element('span', 'on', chart.date.slice(5).replace('-', '/'))] : []));
        button.title = chart.date ? chart.date + '의 전고 돌파 종목을 보는 중입니다. 눌러서 다른 날짜를 고르고, 달력의 오늘을 누르면 오늘로 돌아갑니다.' : '날짜를 골라 그날의 전고 돌파 종목을 봅니다(전고 돌파 표와 같은 날짜)';
        $('chartSource').textContent = (chart.date ? (chart.source === 'snapshot' ? '· 그날 저장된 표' : chart.amount ? '· 그날 분 기록으로 다시 계산한 표(체결강도 · 프로그램 없음)' : '· 저장된 일봉으로 다시 계산한 표(체결강도 · 프로그램 없음)') : '') + (chart.amount ? (chart.date ? ' ' : '') + '· 거래대금 돌파 ' + chart.candle + '분봉' : '');
        // 분봉 크기(2026-12-29): 전고 돌파 표의 분봉 목록과 같은 값(서버가 설정 파일에 저장). 다른 쪽에서 바꾸면 여기서도 바뀐다.
        const select = $('candle');
        if (select && chart.candle && select.value !== chart.candle && [...select.options].some(option => option.value === chart.candle)) { select.value = chart.candle; localStorage.setItem(PREF + 'candle', chart.candle); hover = null; redraw(); }
    }
    async function setChartDate(value) {
        try { await request('/api/multi-tracking/chart-view', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: value }) }); void reload('view'); }
        catch (error) { toast(error.message); }
    }
    if (CHART) {
        $('chartDate').addEventListener('change', () => void setChartDate($('chartDate').value));
        $('chartDateBtn').addEventListener('click', () => { $('chartDate').max = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); try { /* 위: 켜 둔 채 날이 바뀌어도 달력의 '오늘'이 눌리게 */ $('chartDate').showPicker(); } catch { $('chartDate').focus(); } });
        $('addPin').removeAttribute('list'); // 기본 자동완성 목록은 쓰지 않는다
        // 수급 "종목 추가"와 같은 자동완성(stock-suggest.js): 한글 조합 중인 글자는 검색어에서 빼고, ↑ ↓ 로 골라 Enter · 클릭으로 넣는다. 고르지 않고 Enter면 친 코드 · 이름으로 넣는다.
        // 칸을 벗어나기만 해서는 넣지 않는다(예전에는 change로 넣었다).
        const suggest = window.StockSuggest.attach({
            input: $('addPin'), list: $('addPinMenu'), id: 'addPin', closeOnBlur: true,
            load: async text => ((await request('/api/multi-tracking/stock-search?' + new URLSearchParams({ q: text }))).stocks || []).slice(0, 15),
            pick: stock => { $('addPin').value = ''; suggest.reset(); void addManual(stock.name + ' (' + stock.code + ')'); },
            submit: text => { if (!text) return; $('addPin').value = ''; suggest.reset(); void addManual(text); },
            onError: error => toast(error.message),
            render: (button, stock) => { button.className = 'opt'; button.append(element('span', '', stock.name || stock.code), element('span', 'code', stock.code)); }
        });
        setInterval(async () => { // 표에서 날짜 · 종목이 바뀌었는지 3초마다 본다
            if (document.hidden || linkError || busy || chartRev == null) return;
            try { const view = await request('/api/multi-tracking/chart-view'); if (view.rev !== chartRev) void reload('view'); } catch { /* 다음 주기에 다시 */ }
        }, 3000);
    }
    if (!CHART) { // 멀티 트래킹: 걸러진 종목을 목록에서 골라 고정한다. Enter · 클릭으로만 넣고, 칸을 벗어나기만 해서는 넣지 않는다.
        $('addPin').addEventListener('input', showPinMenu);
        $('addPin').addEventListener('focus', showPinMenu);
        $('addPin').addEventListener('blur', () => setTimeout(closeMenu, 120));
        $('addPin').addEventListener('keydown', event => {
            if (event.isComposing || event.keyCode === 229) return; // 한글 조합 중에는 키를 건드리지 않는다
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (menu().hidden) { showPinMenu(); return; }
                if (menuItems.length) { menuActive = (menuActive + (event.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length; drawMenu(); }
            } else if (event.key === 'Escape') closeMenu();
            else if (event.key === 'Enter') {
                event.preventDefault();
                const text = $('addPin').value.trim(), code = (text.match(/\(([0-9A-Za-z]{6})\)\s*$/) || [])[1] || text;
                const stock = menuItems[menuActive] && !menu().hidden ? menuItems[menuActive] : stocksOfTab().find(item => item.code === code || item.name === text);
                if (!text && !stock) return;
                if (!stock) { toast('이 목록에서 찾을 수 없는 종목입니다. 목록에서 골라 주세요.'); return; }
                pickPin(stock);
            }
        });
        menu().addEventListener('mousedown', event => { // 입력칸이 포커스를 잃어 상자가 닫히기 전에 고른다
            event.preventDefault();
            const row = event.target.closest('.opt'); if (row && menuItems[row.dataset.index]) pickPin(menuItems[row.dataset.index]);
        });
    }
    // 구성이 같으면 값만 다시 그린다(1분 갱신이 선택 상자 · 끌기를 끊지 않게)
    function paint() {
        if (!overview || dragging) return;
        const word = filterWord(), meets = code => strengthMatch(code) && trendMatch(code), base = stocksOfTab();
        const stocks = base.filter(stock => (!word || (stock.name || '').includes(word) || (stock.theme || '').includes(word)) && (pins.has(stock.code) || meets(stock.code))); // 핀은 체결강도 · 추세 조건만 이긴다(찾기에는 지면 숨는다)
        refreshAddPin(base.filter(stock => !pins.has(stock.code) && !meets(stock.code)));
        const key = JSON.stringify([tab, word, [...pins].sort().join(), $('strong').value, $('trend').value, overview.stocks.map(s => s.theme), CHART ? overview.stocks.filter(s => s.alert).map(s => s.code) : '', CHART ? overview.stocks.filter(s => s.dropped).map(s => s.code) : '', tab === 'reg' ? overview.stocks.map(groupNamer(overview.stocks)) : '', tab === 'rank' ? rankView : '', stocks.map(s => [s.code, s.list, s.name, s.theme, s.keep, s.no, s.turnover, s.views, s.registered])]);
        const rebuild = key !== structureKey;
        if (rebuild && document.activeElement?.closest?.('.tile select')) return;
        const resized = fitCols(stocksOfTab()); // 거르는 중에도 열 수는 등록 전체 기준(카드 폭이 거름 때문에 커지지 않게, 2026-12-09)
        if (rebuild) { structureKey = key; build(stocks); }
        else if (resized) layout();
        for (const tile of tiles.values()) {
            tile.idle = idleText(tile.stock) || '현재가 ' + lastPrice(tile.code);
            tile.drawn = false;
            if (tile.visible) draw(tile);
            if (!hover) tile.info.textContent = tile.idle;
        }
        showHover();
        $('rankView').hidden = tab !== 'rank';
        $('hint').textContent = CHART ? '' : tab !== 'reg' ? '· 순번: 그 목록의 순위(왼쪽에서 오른쪽, 위에서 아래)'
            : filtering() ? '· 찾거나 거르는 중에는 이동할 수 없습니다' : '· ⠿를 끌어 순서 · 테마 이동';
        $('today').classList.toggle('on', sessionOnly());
        if (!CHART) { // 달력(2027-01-02): 고른 날만 그림 아래에 작게 보인다. 날짜는 서버에 저장하지 않는다(창을 열면 오늘)
            const picked = days.length === 1 && !sessionOnly() ? days[0] : '';
            $('dayBtn').replaceChildren('📅', ...(picked ? [element('span', 'on', picked.slice(5).replace('-', '/'))] : []));
            $('dayPick').value = picked; $('dayPick').max = overview.today; $('dayPick').min = overview.dates[0] || '';
        }
        $('more').disabled = !overview.dates.some(day => day < days[0]);
        markState();
    }
    // 보고 있는 구간 · 확대 · 자동 갱신 상태는 화면에 적지 않고(2026-12-09 요청) #main의 data-state에만 둔다
    function markState() {
        if (!overview) return;
        const range = days.length === 1 ? (days[0] === overview.today ? '당일 ' : days[0] === overview.sessionDay ? '직전 장 ' : '과거 ') + days[0] : days[0] + ' ~ ' + days.at(-1);
        const label = u => { const { i, m } = pointAt(u); return (days.length > 1 ? days[i].slice(5) + ' ' : '') + hhmm(m); };
        main.dataset.state = range + (zoom ? ' · 확대 ' + label(zoom[0]) + '~' + label(zoom[1]) : '') + (overview.live ? ' · 갱신 중' : ' · 갱신 멈춤');
    }

    // ---- 조작
    function markTab() { document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('on', button.dataset.tab === tab)); }
    document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => {
        tab = button.dataset.tab; remember('tab', tab);
        markTab();
        $('filter').value = ''; hover = null; scrollTo(0, 0); paint(); void reload('view');
    }));
    $('today').addEventListener('click', () => { if (!overview) return; days = [overview.sessionDay]; zoom = null; paint(); void reload('view'); });
    if (!CHART) {
        $('dayBtn').addEventListener('click', () => { try { $('dayPick').showPicker(); } catch { $('dayPick').focus(); } });
        $('dayPick').addEventListener('change', () => {
            const day = $('dayPick').value;
            if (!overview || !day) return;
            if (day !== overview.sessionDay && !overview.dates.includes(day)) { toast(day + ' 은 저장된 자료가 없는 날입니다'); paint(); return; }
            days = [day]; zoom = null; hover = null; scrollTo(0, 0); paint(); void reload('view');
        });
    }
    $('more').addEventListener('click', () => {
        const older = overview?.dates.filter(day => day < days[0]).at(-1);
        if (!older) return;
        days = [older, ...days]; zoom = null; paint(); toast('이전 거래일 ' + older + ' 을 붙였습니다'); void reload('view');
    });
    $('unit').addEventListener('change', () => { remember('unit', $('unit').value); hover = null; redraw(); showHover(); });
    const redraw = () => { for (const tile of tiles.values()) { tile.drawn = false; if (tile.visible) draw(tile); } };
    const applyHeight = () => main.style.setProperty('--plot', $('height').value + 'px');
    for (const [id, apply] of [['cols', () => layout()], ['height', applyHeight], ['range', () => {}]])
        $(id).addEventListener('change', () => { remember(id, $(id).value); apply(); redraw(); });
    if (CHART) $('candle').addEventListener('change', () => {
        remember('candle', $('candle').value); hover = null; redraw();
        // 전고 돌파 표의 분봉 목록과 같은 값이라 서버에도 알린다(표가 '거래대금 돌파'일 때는 이 크기로 다시 판정한다)
        request('/api/multi-tracking/chart-view', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ candle: $('candle').value }) }).then(() => reload('view')).catch(error => toast(error.message));
    });
    $('filter').addEventListener('input', paint);
    $('strong').addEventListener('change', () => { strongChoice = $('strong').value; remember('strong', strongChoice); hover = null; scrollTo(0, 0); paint(); });
    $('trend').addEventListener('change', () => { remember('trend', $('trend').value); syncTrend(); hover = null; scrollTo(0, 0); paint(); });
    for (const id of ['method', 'maS', 'maP', 'gap', 'angleS', 'angleP', 'rateS', 'rateP', 'step', 'bars', 'hits']) $(id).addEventListener('change', () => { if (id === 'bars') limitHits(); remember(id.toLowerCase(), $(id).value); if (id === 'bars') remember('hits', $('hits').value); if (id === 'method') syncTrend(); hover = null; paint(); });
    const markView = () => document.querySelectorAll('[data-view]').forEach(button => button.classList.toggle('on', button.dataset.view === rankView));
    document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
        rankView = button.dataset.view; remember('rankview', rankView);
        // 누를 때마다 그 묶음을 지금 순위대로 다시 배치한다(이미 고른 단추를 다시 눌러도). 2026-12-09: '순위순 정렬' 단추를 대신함
        for (const kind of rankKinds()) rankOrder[kind] = [];
        markView(); hover = null; scrollTo(0, 0); paint(); void reload('view');
    }));
    document.addEventListener('dragover', event => { if (!dragging) return; if (event.clientY < 120) scrollBy(0, -18); else if (event.clientY > innerHeight - 70) scrollBy(0, 18); });
    addEventListener('resize', () => { layout(); redraw(); });
    // 화면 전체 PNG(2026-12-12): 보이지 않는 칸도 모두 그린 뒤, 크기를 앱(독립창)에 알려 스크롤 아래까지 한 장으로 저장하게 한다.
    // 매일 00:30 저장 스크립트(scripts/multi-tracking-image)도 같은 준비 함수를 쓴다.
    function prepareCapture() {
        for (const tile of tiles.values()) { tile.visible = true; tile.drawn = false; draw(tile); }
        const root = document.documentElement;
        return { width: Math.ceil(Math.max(root.scrollWidth, innerWidth)), height: Math.ceil(root.scrollHeight) };
    }
    window.multiTrackingPrepareCapture = prepareCapture;
    // 매일 저장 스크립트(2026-12-22): 사용자가 고른 추세 설정과 상관없이 추세는 늘 '전체'로 그려 모든 종목을 저장한다.
    // 서버 설정에 저장하지 않는다(remember를 부르지 않음). 그래야 사용자가 쓰는 화면의 추세 설정이 바뀌지 않는다.
    // 저장이 끝나면 multiTrackingRestoreTrend로 원래 추세 설정으로 되돌린다(고른 값은 trendBeforeCapture에 둔다).
    let trendBeforeCapture = null;
    window.multiTrackingShowAllTrend = () => { if ($('trend').value !== 'all') { trendBeforeCapture = $('trend').value; $('trend').value = 'all'; syncTrend(); hover = null; scrollTo(0, 0); paint(); } return $('trend').value; };
    window.multiTrackingRestoreTrend = () => { if (trendBeforeCapture != null) { $('trend').value = trendBeforeCapture; trendBeforeCapture = null; syncTrend(); hover = null; scrollTo(0, 0); paint(); } return $('trend').value; };
    $('png').addEventListener('click', () => {
        if (!window.chrome?.webview) { toast('PNG 저장은 멀티 트래킹 창(앱)에서 됩니다.'); return; }
        const size = prepareCapture();
        capturing = true; setTimeout(() => { capturing = false; }, 60000); // 저장 위치를 고르는 동안도 포함. 끝나면 아래에서 바로 푼다
        window.chrome.webview.postMessage('save-png:' + size.width + ',' + size.height);
    });
    window.multiTrackingPngDone = (ok, text) => { setTimeout(() => { capturing = false; }, 1500); toast(ok ? 'PNG를 저장했습니다: ' + text : text || 'PNG 저장을 취소했습니다.'); };
    const topmost = $('topmost');
    const sendTopmost = () => window.chrome?.webview?.postMessage('topmost:' + topmost.checked);
    topmost.addEventListener('change', () => { remember('topmost', String(topmost.checked)); sendTopmost(); });
    // 저장된 값(localStorage)을 화면에 적용한다. 없는 값은 처음 상태.
    function applySettings() {
        const saved = key => localStorage.getItem(PREF + key);
        tab = saved('tab') === 'rank' ? 'rank' : 'reg'; markTab();
        rankView = RANKS[saved('rankview')] ? saved('rankview') : 'all'; markView();
        for (const [id, fallback] of [['height', CHART ? '420' : '312'], ['range', '50'], ['strong', ''], ['trend', 'all'], ['method', 'B'], ['maS', '5'], ['maP', '5'], ['gap', '20'], ['angleS', '15'], ['angleP', '15'], ['rateS', '0.25'], ['rateP', '0.4'], ['step', '1'], ['bars', '3'], ['hits', '2'], ['unit', 'qty']]) {
            const key = id.toLowerCase().replace('mas', 'mas').replace('map', 'map');
            $(id).value = [...$(id).options].some(option => option.value === saved(key)) ? saved(key) : fallback;
        }
        if (CHART) $('candle').value = ['1', '2', '3', '5', '10'].includes(saved('candle')) ? saved('candle') : '3';
        strongChoice = $('strong').value; loadPins(saved('pins')); limitHits(); syncTrend();
        applyHeight(); fitCols();
        topmost.checked = saved('topmost') === 'true'; sendTopmost();
        if (CHART) { tab = 'reg'; $('trend').value = 'all'; syncTrend(); } // 멀티 차트는 순위 탭 · 추세 설정이 없다
    }
    applySettings();
    // 메인 화면에서 버튼을 다시 누르면 앱이 열린 창에 새 여는 토큰을 준다(앱이 항상 위를 끄므로 되돌린다)
    window.refreshNativeMultiTrackingCredentials = next => { sendTopmost(); ready = exchange(next); return reload('full'); };
    // 장중(평일 08:00~20:01)에만 1분마다. 서버가 휴장일이라고 하면 멈춘다. 날짜가 바뀌면 한 번 다시 읽는다.
    setInterval(() => {
        if (document.hidden || linkError) return;
        const now = kstNow(), minute = now.getUTCHours() * 60 + now.getUTCMinutes(), today = now.toISOString().slice(0, 10);
        const weekday = ![0, 6].includes(now.getUTCDay());
        if (weekday && minute >= OPEN && minute <= CLOSE + 1 && !(overview?.today === today && !overview.trading)) void reload('tick');
        else if (overview && overview.today !== today) void reload('view');
    }, 60000);
    // 숨어 있던 창이 다시 보이면 1분 주기를 기다리지 않고 바로 읽는다. 마감 뒤에 다시 봐도 놓친 구간이 채워진다.
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !linkError && overview) void reload('view'); });
    void loadSettings().then(() => reload('full'));
})();
