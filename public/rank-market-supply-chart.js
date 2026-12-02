(() => {
    'use strict';
    const series = ['program', 'foreign', 'institution', 'individual'];
    const names = { individual: '개인', foreign: '외국인', institution: '기관', program: '프로그램' };
    const colors = { individual: '#339af0', foreign: '#e11d48', institution: '#16a34a', program: '#8b5cf6' };
    const dayKey = t => window.RankChartAxis?.kstDay ? window.RankChartAxis.kstDay(t) : new Date(t + 9 * 3600000).toISOString().slice(0, 10);
    const clock = t => window.RankChartAxis?.kstMinute ? window.RankChartAxis.kstMinute(t).slice(11, 16) : new Date(t + 9 * 3600000).toISOString().slice(11, 16);
    const formatAmount = (n, signed = true) => Number.isFinite(n) ? `${signed && n > 0 ? '+' : ''}${n.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}` : '미제공';
    // 더 과거 쪽을 앞에 붙일 때(겹치는 시각이 없을 때)는 전체를 다시 합치고 정렬하지 않는다(2026-11-22).
    const prependOlder = (previous, incoming) => {
        if (!incoming.length) return previous.slice();
        const sorted = incoming.every((p, i) => !i || incoming[i - 1].t < p.t) ? incoming : [...incoming].sort((a, b) => a.t - b.t);
        return !previous.length || sorted.at(-1).t < previous[0].t ? [...sorted, ...previous] : null;
    };
    const mergeByTime = (previous, incoming) => prependOlder(previous, incoming) || [...new Map([...previous, ...incoming].map(p => [p.t, p])).values()].sort((a, b) => a.t - b.t);
    function mergeFlow(previous, incoming) {
        const fast = prependOlder(previous, incoming);
        if (fast) return fast;
        const points = new Map(previous.map(point => [point.t, point]));
        for (const point of incoming) {
            const old = points.get(point.t), merged = { ...old, ...point };
            for (const field of series) if (!Number.isFinite(point[field]) && Number.isFinite(old?.[field])) merged[field] = old[field];
            points.set(point.t, merged);
        }
        return [...points.values()].sort((a,b) => a.t - b.t);
    }
    const displayFlow = source => source;
    // Other markets' flow, shared by every card, so all markets in a card share one y scale.
    const peerStore = new Map(), peerRedraws = new Set(), PEER_FRESH = 60000, PEER_PAGES = 20;
    async function peerRequest(url) {
        const response = await fetch(url, { cache: 'no-store' }), data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || '수급 조회 실패');
        return data;
    }
    // anchor(YYYYMMDD): 과거 분봉 구간 보기의 끝 날짜. 그 날짜부터 받고(오늘부터 하루씩 거슬러 오지 않음), 지난 자료라 다시 받지 않는다(2026-11-22).
    // 예전에는 오늘부터 구간 시작까지 하루씩 받아 7~8월 구간에서 요청 227번 · 24MB가 나갔다.
    function ensurePeer(key, urlFor, fromDay, anchor = '') {
        let entry = peerStore.get(key);
        if (!entry) peerStore.set(key, entry = { points: [], cursor: undefined, hasMore: false, at: 0, failedAt: 0, job: null });
        if (entry.job || Date.now() - entry.failedAt < PEER_FRESH) return;
        const latest = urlFor(anchor);
        const stale = !entry.at || !anchor && Date.now() - entry.at >= PEER_FRESH && window.TradingRefresh?.allowsUrl?.(new URL(latest, location.href)) !== false;
        const earliest = () => { const p = entry.points.find(p => series.some(f => Number.isFinite(p[f]))); return p ? dayKey(p.t) : ''; };
        // 커서(다음에 받을 날)가 화면 첫날보다 이르면 멈춘다(2026-11-22 오라클 재측정: 10/26 이전은 수급 값이 없는 날이라
        // earliest()가 비어 구간 시작을 지나 2월까지 하루씩 받았다).
        const needsHistory = () => entry.hasMore && entry.cursor && fromDay && entry.cursor >= fromDay.replaceAll('-', '') && (!earliest() || earliest() > fromDay);
        if (!stale && !needsHistory()) return;
        const merge = data => { entry.points = mergeFlow(entry.points, (data.points || []).filter(p => Number.isFinite(p.t))); };
        entry.job = (async () => {
            if (stale) {
                const data = await peerRequest(latest); merge(data);
                if (entry.cursor === undefined) { entry.cursor = data.cursor; entry.hasMore = data.has_more === true; }
                entry.at = Date.now();
            }
            for (let i = 0; i < PEER_PAGES && needsHistory(); i++) {
                const previous = entry.cursor, data = await peerRequest(urlFor(previous)); merge(data);
                entry.cursor = data.cursor; entry.hasMore = data.has_more === true && !!data.cursor && data.cursor !== previous;
            }
        })().catch(() => { entry.failedAt = Date.now(); }).finally(() => { entry.job = null; peerRedraws.forEach(redraw => redraw()); });
    }
    async function request(url, options) {
        const response = await (window.RankChartCache?.fetch || fetch)(url, options), data = await response.json();
        if (!response.ok || !data.success) throw Object.assign(new Error(data.error || '수급 조회 실패'), { status: response.status });
        return data;
    }
    function initialize(broker = '', secondary = false) {
        // 화면에 만드는 시장 수급 카드는 'test' 두 장(위 · 아래)뿐이다. 증권사별 단독 카드(한투 · 키움 · LS)와 예전 통합 카드
        // 변형은 2026-11-22에 정리했다. 아래 isTest · combined는 그 두 장의 동작(현물 키움 · 선물 한투 · 일봉 LS 섞기)을 뜻한다.
        if (broker !== 'test') return;
        const isTest = true, combined = true;
        const format = (n, signed = true) => Number.isFinite(n) ? `${formatAmount(n / 100, signed)}억원` : formatAmount(n, signed);
        const axisId = isTest ? (secondary ? 'testMarketSupplySecondary' : 'testMarketSupply') : 'marketSupply';
        const panelId = isTest ? (secondary ? 'rankTestMarketSupplySecondaryChartPanel' : 'rankTestMarketSupplyChartPanel') : 'rankMarketSupplyChartPanel';
        const eventName = name => isTest ? name.replace('rank-market-supply', secondary ? 'rank-test-market-supply-secondary' : 'rank-test-market-supply') : name;
        const api = name => isTest ? name.replace('MarketSupply', secondary ? 'TestMarketSupplySecondary' : 'TestMarketSupply') : name;
        const endpoint = '/api/market-supply/chart';
        const storageKey = isTest ? (secondary ? 'rankTestMarketSupplySecondarySelectedV1' : 'rankTestMarketSupplySelectedV1') : 'rankMarketSupplySelectedV1';
        if (window.rankIndependentClient) return;
        const breadth = document.getElementById('rankBreadthChartPanel'), row = window.rankIndependentClient ? document.getElementById('tab_rank') : breadth?.closest('.rank-chart-row');
        if (!row || document.getElementById(panelId)) return;
        const panel = document.createElement('section');
        panel.id = panelId; panel.className = 'panel rank-adr-panel rank-supply-panel rank-market-supply-panel';
        panel.setAttribute('aria-label', '시장 수급 차트');
        panel.innerHTML = `<div class="concentration-chart-header"><h2>시장 수급</h2></div>
            <div class="rank-adr-controls"><button type="button" data-mode="day" class="active" aria-pressed="true">일봉</button><button type="button" data-mode="minute" aria-pressed="false">1분봉(누적)</button>
            <button type="button" class="concentration-candle-toggle" aria-expanded="false">캔들차트</button></div>
            <div class="supply-legend">${series.map(s => `<button type="button" data-series="${s}" aria-label="${names[s]} 표시" title="${names[s]} 표시 전환" aria-pressed="true" style="color:${colors[s]}"><span>${Array.from(names[s])[0]}</span><output><span class="supply-value-number">—</span><span class="supply-value-unit"></span></output></button>`).join('')}</div>
            <div class="chart-hover-info" hidden></div><div class="rank-adr-area"><canvas role="img" aria-label="개인 외국인 기관 프로그램 순매수대금 차트"></canvas></div>
            <div class="rank-adr-candle-area" hidden><span class="market-candle-label"></span><canvas role="img" aria-label="선택 시장 지수 캔들차트"></canvas></div>
            <div class="concentration-chart-footer rank-adr-zoom"><input type="range" min="0" max="0" value="0" aria-label="수급 과거 구간 이동" disabled><div class="concentration-controls"><button type="button" aria-label="시장 수급 차트 축소">−</button><button type="button" aria-label="시장 수급 차트 확대">+</button></div></div>
            <button type="button" data-action="more" class="concentration-icon-button" title="과거 데이터 더 불러오기" aria-label="과거 데이터 더 불러오기"><svg width="28" height="28" viewBox="0 0 34 34" shape-rendering="crispEdges" aria-hidden="true"><rect x="1" y="1" width="32" height="32" fill="#ededed"/><path d="M10 5v20" stroke="#737373" stroke-width="2"/><rect x="6" y="9" width="9" height="12" fill="#505050"/><path d="M22 5v20" stroke="#c0c0c0" stroke-width="2"/><rect x="18" y="9" width="9" height="12" fill="#969696"/><path d="M25 21v10M21 26h10" stroke="#444444" stroke-width="4"/></svg></button><p class="rank-adr-status" role="status"></p>`;
        row.append(panel);
        const titleSource = '';
        // Futures selections are titled 시장 선물 수급.
        const paintTitle = () => { panel.querySelector('h2').textContent = (selected.startsWith('futures') ? '시장 선물 수급' : '시장 수급') + titleSource; };
        window.RankSupplyGuide?.attach(panel, isTest ? 'marketTest' : 'market', 'test');
        panel.querySelector('.rank-adr-controls').append(panel.querySelector('.supply-legend'));
        const latestDate = document.createElement('span'); latestDate.className = 'supply-latest-date'; latestDate.textContent = '—';
        panel.querySelector('.supply-legend').prepend(latestDate);
        panel.querySelector('[data-mode="minute"]').after(panel.querySelector('[data-action="more"]'));
        const canvas = panel.querySelector('.rank-adr-area canvas'), ctx = canvas.getContext('2d');
        const candleArea = panel.querySelector('.rank-adr-candle-area'), candle = candleArea.querySelector('canvas'), cc = candle.getContext('2d');
        const info = panel.querySelector('.chart-hover-info'), status = panel.querySelector('[role="status"]');
        const slider = panel.querySelector('input[type="range"]');
        const more = panel.querySelector('[data-action="more"]');
        const stockSelect = window.RankChartAxis.marketChoice(isTest ? (secondary ? 'test-market-supply-secondary' : 'test-market-supply') : 'market-supply',[], 'kospi','시장 수급 시장 선택');
        panel.querySelector('.concentration-chart-header h2').after(stockSelect);
        stockSelect.addEventListener('change', () => { if (stockSelect.value) choose(stockSelect.value); });
        let flowCoverageFirst = '';
        const defaultSelected = isTest ? (secondary ? 'futuresKosdaq' : 'futures') : 'kospi';
        let selected = defaultSelected, mode = 'day', cursor = null, hasMore = false, loading = false, historyLoaded = false;
        let flowLoading=false;
        const minuteDays = new Set();
        let priceCursor = null, candleLoading = false;
        let points = [], candles = [], start = 0, count = null, hover = null, drag = null, geometry;
        let controller, candleController, revision = 0, candleRevision = 0, refreshing = false, refreshPending = false;
        let showCandles = false, candleMessage = '', chartMessage = '', configError = '';
        let candleRangeKey='', candleRangePending='', candleSchedule=false, candleRangeError='', candleEnsureActive=false;
        const visibleSeries = new Set(series);
        const selectionStorage=window.rankIndependentClient?sessionStorage:localStorage;
        try { selected = selectionStorage.getItem(storageKey) || defaultSelected; if (!['kospi','kosdaq','futures','futuresKosdaq'].includes(selected)) selected='kospi'; } catch {}
        function remember() { try { selectionStorage.setItem(storageKey, selected); } catch {} }
        function setStatus() { status.textContent = [configError, chartMessage, candleMessage].filter(Boolean).join(' · '); status.title = status.textContent; }
        // Minute mode only: share the y range across the card's markets.
        let ySync = true;
        try { ySync = selectionStorage.getItem(storageKey + ':ySync') !== '0'; } catch {}
        const ySyncLabel = document.createElement('label'); ySyncLabel.className = 'market-supply-y-sync';
        ySyncLabel.title = '분봉에서 4개 시장의 Y축 범위를 가장 큰 금액 기준으로 맞춤';
        ySyncLabel.innerHTML = '<input type="checkbox"><span>y축 동기화</span>';
        const ySyncBox = ySyncLabel.querySelector('input'); ySyncBox.checked = ySync; panel.append(ySyncLabel);
        function paintYSync() { const show = mode === 'minute'; ySyncLabel.hidden = !show; panel.classList.toggle('y-sync-visible', show); ySyncBox.checked = ySync; }
        ySyncBox.addEventListener('change', () => {
            ySync = ySyncBox.checked; try { selectionStorage.setItem(storageKey + ':ySync', ySync ? '1' : '0'); } catch {}
            draw(); publish(); if (typeof saveAppData === 'function') saveAppData();
        });
        const settings = () => ({ selected, mode, visibleSeries: [...visibleSeries], ySync });
        window[api('getRankMarketSupplyDisplaySettings')] = settings;
        window[api('applyRankMarketSupplyDisplaySettings')] = value => {
            if (!value) return;
            const oldMarket = selected, oldMode = mode;
            if (['kospi','kosdaq','futures','futuresKosdaq'].includes(value.selected)) selected=value.selected;
            if (['day','minute'].includes(value.mode)) mode=value.mode;
            if (typeof value.ySync === 'boolean') { ySync = value.ySync; try { selectionStorage.setItem(storageKey + ':ySync', ySync ? '1' : '0'); } catch {} }
            if (Array.isArray(value.visibleSeries) && value.visibleSeries.some(s=>series.includes(s))) { visibleSeries.clear();value.visibleSeries.filter(s=>series.includes(s)).forEach(s=>visibleSeries.add(s)); }
            panel.querySelectorAll('[data-series]').forEach(b=>b.setAttribute('aria-pressed',String(visibleSeries.has(b.dataset.series))));
            panel.querySelectorAll('[data-mode]').forEach(b=>{b.classList.toggle('active',b.dataset.mode===mode);b.setAttribute('aria-pressed',String(b.dataset.mode===mode));});
            paintStocks();remember();
            if (selected === oldMarket && mode === oldMode) { draw(); return; }
            clearView();void load();
        };
        function publish() { document.dispatchEvent(new CustomEvent(eventName('rank-market-supply-state'), { detail: settings() })); }
        panel.addEventListener('change',()=>{if(typeof saveAppData==='function')saveAppData();});
        panel.addEventListener('click',event=>{if(event.target.closest('[data-mode],[data-series]') && typeof saveAppData==='function')queueMicrotask(()=>saveAppData());});
        panel.addEventListener('click', event => { if (event.target.closest('[data-mode], [data-series], .concentration-candle-toggle')) queueMicrotask(publish); });
        stockSelect.addEventListener('change', () => queueMicrotask(publish));
        function clearView() {
            candleController?.abort();++candleRevision;candleLoading=false;
            todayOnly=true;
            candleRangeKey='';candleRangePending='';
            points = []; candles = []; start = 0; count = null; hover = null; info.hidden = true;
            cursor = null; hasMore = false; historyLoaded = false; flowCoverageFirst = '';
            minuteDays.clear();
            priceCursor = null;
            candleMessage = ''; chartMessage = ''; draw();
        }
        const marketCodes = () => ['kospi','kosdaq','futures','futuresKosdaq'];
        const flowEndpoint = code => isTest && code.startsWith('futures') ? '/api/ls-futures-test/chart' : combined ? mode==='day'?'/api/ls-market-supply/chart':code.startsWith('futures')?'/api/market-supply/chart':'/api/kiwoom-market-supply/chart' : endpoint;
        // Flow of the other markets inside the visible window, for a shared y scale.
        // The window must not depend on the selected market: spot shows 08:00-20:00 while futures also
        // show the preceding night, so the full view matches trading days (night 18:00+ belongs to the
        // next open day) and a zoomed view uses the shared time axis.
        // 18시 이후(야간)는 다음 개장일. 날마다 한 번만 계산한다(2026-11-22, 그릴 때마다 봉마다 Date를 만들어 느렸다).
        const nextOpenCache = new Map(), tradingDayByTime = new Map();
        let tradingDayCalendar = null;
        // 같은 봉은 그릴 때마다 다시 묻게 되므로 시각별로 기억한다(장 달력이 바뀌면 비운다).
        function tradingDay(t) {
            const calendarNow = window.TradingRefresh?.state?.days || null;
            if (calendarNow !== tradingDayCalendar) { tradingDayCalendar = calendarNow; tradingDayByTime.clear(); }
            let known = tradingDayByTime.get(t);
            if (known === undefined) { known = tradingDayOf(t); if (tradingDayByTime.size > 200000) tradingDayByTime.clear(); tradingDayByTime.set(t, known); }
            return known;
        }
        function tradingDayOf(t) {
            let day = dayKey(t);
            if (Math.floor(((t + 32400000) % 86400000) / 3600000) < 18) return day;
            const calendar = window.TradingRefresh?.state?.days || {};
            const cached = nextOpenCache.get(day);
            if (cached && cached.calendar === calendar) return cached.day;
            const from = day;
            for (let i = 0; i < 10; i++) {
                day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
                if (![0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay()) && calendar[day] !== false) break;
            }
            if (nextOpenCache.size > 2000) nextOpenCache.clear();
            nextOpenCache.set(from, { calendar, day });
            return day;
        }
        function peerRows(rows, zoomed = false) {
            if (!rows.length || mode !== 'minute' || !ySync) return [];
            const fromDay = dayKey(rows[0].t);
            let inWindow;
            if (zoomed) {
                const domain = window.RankChartAxis.minuteDomain?.(rows, p => p.t), at = s => Date.parse(String(s).replace(' ', 'T') + ':00+09:00');
                const first = Number.isFinite(at(domain?.first)) ? at(domain.first) : rows[0].t, last = Number.isFinite(at(domain?.last)) ? at(domain.last) + 59999 : rows.at(-1).t;
                inWindow = p => p.t >= first && p.t <= last;
            } else {
                const days = new Set(rows.map(p => tradingDay(p.t)));
                inWindow = p => days.has(tradingDay(p.t));
            }
            const canFetch = !(window.rankManagedChartRefresh && !window.rankChartRefreshStarted);
            const windowEnd = mode === 'minute' ? (window.RankChartAxis.minuteWindow?.()?.to || '').replaceAll('-', '') : '';
            return marketCodes().filter(code => code !== selected).flatMap(code => {
                const path = flowEndpoint(code), key = `${path}|${code}|${mode}|${windowEnd}`;
                // 다른 시장은 y축용 수급만 쓰므로 가격을 받지 않는다(2026-11-22). 키움 시장 수급도 가격을 붙이면 서버가 지난날마다
                // 지수 분봉을 오늘부터 거슬러 찾아(한 번에 2~10초) 수급이 없는 10/26 이전 날까지 이어 갔다.
                const urlFor = page => `${path}?${new URLSearchParams({ code, mode, ...(mode === 'minute' ? { prices: '0' } : {}), ...(page ? { cursor: page } : {}) })}`;
                if (canFetch) ensurePeer(key, urlFor, fromDay, windowEnd);
                return (peerStore.get(key)?.points || []).filter(inWindow);
            });
        }
        peerRedraws.add(() => draw());
        function surface(c, context) {
            const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
            c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
            context.setTransform(dpr, 0, 0, dpr, 0, 0); context.clearRect(0, 0, w, h);
            context.font = '12px Inter, sans-serif'; return { w, h };
        }
        // 조회 중 그리기는 다음 화면 프레임에 한 번으로 묶는다(2026-11-22, 종목 수급 카드와 같은 방식). 과거 구간에서 하루씩 받는 쪽마다
        // 바로 2~3번씩 그려 오라클에서 이 카드의 응답 처리만 1~2초가 걸렸다. 사용자 조작에 따른 그리기는 그대로 바로 한다.
        let drawPending = null;
        function requestDraw() {
            if (drawPending) return;
            const run = () => { drawPending = null; draw(); };
            drawPending = typeof requestAnimationFrame === 'function' && !document.hidden ? { frame: requestAnimationFrame(run) } : { timer: setTimeout(run, 16) };
        }
        function draw() {
            if (drawPending) { if (drawPending.frame) cancelAnimationFrame(drawPending.frame); else clearTimeout(drawPending.timer); drawPending = null; }
            const received=mode==='day' && points.length ? `수급 · 투자자 ${points.filter(p=>['individual','foreign','institution'].some(s=>Number.isFinite(p[s]))).length}/${points.length}일 · 프로그램 ${points.filter(p=>Number.isFinite(p.program)).length}/${points.length}일` : '수급';
            window.RankChartAxis.loadingBar(canvas.parentElement,flowLoading,received);
            window.RankChartAxis.loadingBar(candleArea,candleLoading,'캔들');
            const { w, h } = surface(canvas, ctx);
            {const view=window.RankChartAxis.sharedRange(axisId,points,p=>p.t,mode,start,count,draw);start=view.start;count=view.count;}
            const n = Math.min(points.length, count ?? points.length);
            start = Math.max(0, Math.min(start, points.length - n));
            const rows = displayFlow(points, mode).slice(start, start + n), indices = new Map(rows.map((p, i) => [p.t, i]));
            const left = 12, right = w - 82, top = 10, bottom = h - 34;
            const sessionX=window.RankChartAxis.sessionX(rows,p=>p.t,left,right,mode==='minute',mode==='day');
            const x = t => sessionX?sessionX(t):left + indices.get(t) / Math.max(1, n - 1) * (right - left);
            slider.max = String(points.length - n); slider.value = String(start); slider.disabled = n >= points.length;
            window.RankChartAxis.updateSlider(axisId,slider);
            panel.querySelector('[aria-label="시장 수급 차트 확대"]').disabled = n <= 10;
            panel.querySelector('[aria-label="시장 수급 차트 축소"]').disabled = n >= points.length;
            more.hidden = false; more.disabled = !selected || !(hasMore || mode === 'minute' && priceCursor) || loading || mode === 'minute' && candleLoading;
            // 최소 · 최대만 필요하니 배열을 만들지 않고 한 번 훑는다(2026-11-22: 과거 구간에서 그릴 때마다 봉 수 × 항목 수의 배열을 만들어 느렸다).
            const seriesList = [...visibleSeries];
            let min = 0, max = 0, valueCount = 0;
            const scan = list => { for (const p of list) for (const s of seriesList) { const v = p[s]; if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; if (list === rows) valueCount++; } } };
            scan(rows);
            scan(peerRows(rows, n < points.length));
            const values = { length: valueCount };
            const span = Math.max(1, max - min), padding = span * .08; min -= padding; max += padding;
            const y = v => bottom - (v - min) / (max - min) * (bottom - top);
            geometry = { rows, left, right, top, bottom, x, y, min, max, extents: {} };
            if (w <= 100 || h <= 50) return;
            const muted = getComputedStyle(panel).getPropertyValue('--text-muted').trim() || '#64748b';
            function grid(context, width, low, high, toY, unit = true, showLabels = true) {
                for (let i = 0; i < 5; i++) {
                    const value = low + (high - low) * i / 4, py = toY(value);
                    context.strokeStyle = '#b8c1cc'; context.setLineDash([3, 5]); context.lineWidth = 1;
                    context.beginPath(); context.moveTo(left, py); context.lineTo(right, py); context.stroke();
                    context.fillStyle = muted; context.textAlign = 'right';
                    // Amounts are in 백만원: axis labels show whole 억원 (rounded).
                    if (showLabels) context.fillText(unit ? format((Math.round(value / 100) || 0) * 100, false) : value.toLocaleString('ko-KR', { maximumFractionDigits: 1 }), width - 4, py + 4);
                }
                context.setLineDash([]);
            }
            const boundaryXs = [];
            rows.forEach((point,i) => {
                const length = mode === 'minute' ? 10 : 7;
                if (i && dayKey(point.t).slice(0,length) !== dayKey(rows[i-1].t).slice(0,length)
                    && (!boundaryXs.length || x(point.t) - boundaryXs.at(-1) >= 32)) boundaryXs.push(x(point.t));
            });
            function boundaries(context, upper, lower) {
                if(mode==='minute'){window.RankChartAxis.drawDayBoundaries(context,left,right,upper,lower);return;}
                context.save(); context.strokeStyle = '#b8c1cc'; context.lineWidth = 1; context.setLineDash([3,5]);
                boundaryXs.forEach(px => { context.beginPath(); context.moveTo(px,upper); context.lineTo(px,lower); context.stroke(); }); context.restore();
            }
            const lanes = new Map();
            if (mode === 'day') {
                const laneHeight=(bottom-top)/4;
                series.forEach((field,i)=>{
                    const zero=top+laneHeight*(i+.5);
                    let extent=1;
                    for(const p of rows)if(Number.isFinite(p[field]))extent=Math.max(extent,Math.abs(p[field]));
                    geometry.extents[field]=extent;lanes.set(field,{zero,y:value=>zero-value/extent*(laneHeight/2-9)});
                    ctx.save();ctx.strokeStyle='#64748b';ctx.lineWidth=1.5;ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(left,zero);ctx.lineTo(right,zero);ctx.stroke();ctx.restore();
                    ctx.fillStyle=colors[field];ctx.textAlign='right';ctx.save();ctx.textBaseline='middle';ctx.fillText(names[field],w-4,zero);ctx.restore();
                });
            } else grid(ctx, w, min, max, y, true, values.length > 0);
            boundaries(ctx,top,bottom);
            if (mode !== 'day' && values.length) {
                ctx.save();ctx.strokeStyle='#64748b';ctx.lineWidth=1.5;ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(left,y(0));ctx.lineTo(right,y(0));ctx.stroke();
                ctx.fillStyle='#64748b';ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillText('0',right+4,y(0));ctx.restore();
            }
            const ticks = window.RankChartAxis.eightTick(ctx,window.RankChartAxis.ticks(ctx, rows, p=>p.t, p=>x(p.t), left, right, mode),left,right,mode==='minute',window.RankChartAxis.sessionStartLabel(rows,p=>p.t));
            function timeAxis(context, height) {
                context.fillStyle = muted; context.textAlign = 'center';
                ticks.forEach(({label,labelX})=>context.fillText(label,labelX,height-8));
            }
            timeAxis(ctx, h);
            const latestDates = [...new Set(series.map(s => points.findLast(point => Number.isFinite(point[s])))
                .filter(Boolean).map(point => dayKey(point.t)))].sort();
            latestDate.textContent = latestDates.length > 1 ? `${latestDates[0]} ~ ${latestDates.at(-1)}` : latestDates[0] || '—';
            series.forEach(s => {
                const button = panel.querySelector(`[data-series="${s}"]`), last = points.findLast(point => Number.isFinite(point[s]));
                const label=last ? `${last[s] > 0 ? '+' : ''}${(last[s] / 100).toLocaleString('ko-KR', { maximumFractionDigits: 0 })}억원` : points.length ? '미제공' : '—', unit=label.match(/(억원|천주|주)$/)?.[0] || '';
                button.querySelector('.supply-value-number').textContent=unit ? label.slice(0,-unit.length) : label;
                button.querySelector('.supply-value-unit').textContent=unit;
                button.querySelector('output').title = last ? `${label} · ${dayKey(last.t)} ${clock(last.t)} 기준` : '관측값 없음';
                button.querySelector('output').style.color = colors[s];
                let stamp=button.querySelector('.supply-observed-time');
                if(!stamp){stamp=document.createElement('small');stamp.className='supply-observed-time';button.append(stamp);}
                stamp.textContent=mode==='minute' && last ? clock(last.t) : '';
                if (!visibleSeries.has(s)) return;
                if (mode === 'day') {
                    const lane=lanes.get(s), positions=rows.map(p=>x(p.t));
                    const spacing=positions.length>1?Math.min(...positions.slice(1).map((v,i)=>v-positions[i])):8;
                    const width=Math.max(1,Math.min(12,spacing*.7));
                    rows.forEach(p=>{if(!Number.isFinite(p[s]) || p[s]===0)return;const py=lane.y(p[s]);ctx.fillStyle=p[s]>0?'#e11d48':'#2563eb';ctx.fillRect(x(p.t)-width/2,Math.min(lane.zero,py),width,Math.max(1,Math.abs(py-lane.zero)));});
                    return;
                }
                ctx.strokeStyle = colors[s]; ctx.lineWidth = 2; ctx.beginPath(); let previous;
                rows.forEach(p => {
                    if (!Number.isFinite(p[s]) || p[s] === 0) { previous = null; return; }
                    const gap = mode === 'minute' && previous && p.t - previous.t > 60000;
                    if (!previous || gap) ctx.moveTo(x(p.t), y(p[s])); else ctx.lineTo(x(p.t), y(p[s]));
                    previous = p;
                }); ctx.stroke();
                if(mode==='minute'){
                    ctx.save();ctx.setLineDash([3,4]);ctx.beginPath();let observed;
                    rows.forEach(p=>{if(!Number.isFinite(p[s]))return;
                        if(observed && window.RankChartAxis.intradayGap(observed.t,p.t,930)){
                            ctx.moveTo(x(observed.t),y(observed[s]));ctx.lineTo(x(p.t),y(p[s]));
                        }observed=p;
                    });ctx.stroke();ctx.restore();
                }
                rows.forEach(p => {
                    if (!Number.isFinite(p[s]) || p[s] === 0) return;
                    if (p.t === last?.t || p.t === hover || rows.length === 1) {
                        ctx.fillStyle = p.t === last?.t && dayKey(p.t) === dayKey(Date.now()) ? '#f97316' : colors[s];
                        ctx.beginPath(); ctx.arc(x(p.t), y(p[s]), 3, 0, Math.PI * 2); ctx.fill();
                    }
                });
            });
            function cursor(context, height) {
                if (hover == null || !indices.has(hover)) return;
                context.strokeStyle = '#000'; context.lineWidth = 1; context.setLineDash([3, 3]);
                context.beginPath(); context.moveTo(x(hover), top); context.lineTo(x(hover), height - 30); context.stroke(); context.setLineDash([]);
            }
            function valueBadge(context, value, py, color, height, label) {
                const cy = Math.max(top + 9, Math.min(height - 39, py));
                context.strokeStyle = color; context.lineWidth = 1; context.setLineDash([3, 3]);
                context.beginPath(); context.moveTo(left, py); context.lineTo(right, py); context.stroke(); context.setLineDash([]);
                const width = context.measureText(label).width + 8;
                context.fillStyle = color; context.fillRect(w - width, cy - 9, width, 18);
                context.fillStyle = '#fff'; context.textAlign = 'right'; context.fillText(label, w - 4, cy + 4);
            }
            function selection(context, height) {
                if (!drag) return;
                context.fillStyle = '#339af033'; context.fillRect(Math.min(drag.from, drag.to), top, Math.abs(drag.to - drag.from), height - 30 - top);
            }
            cursor(ctx, h); selection(ctx, h);
            if (hover != null && indices.has(hover)) {
                const point = rows.find(p => p.t === hover);
                info.replaceChildren(document.createTextNode(`${dayKey(hover)}${mode === 'minute' ? ` ${clock(hover)}` : ''}`));
                series.forEach(s => {
                    const label = document.createElement('span'); label.style.color = colors[s];
                    const carriedAt = point[`${s}_carried_from`];
                    label.textContent = ` · ${names[s]} ${format(point[s])}${Number.isFinite(carriedAt) ? ` (${clock(carriedAt)} 최종 관측값)` : ''}`; info.append(label);
                    if (mode !== 'day' && visibleSeries.has(s) && Number.isFinite(point[s]) && point[s] !== 0) valueBadge(ctx, point[s], y(point[s]), colors[s], h, format(point[s]));
                });
                info.hidden = false;
            }
            panel.dataset.chartMode=mode;
            panel.dataset.market=selected;
            if (!showCandles) return;
            if((mode==='minute' || isTest && mode==='day') && !candleSchedule){
                candleSchedule=true;queueMicrotask(()=>{candleSchedule=false;void loadCandles();});
            }
            const size = surface(candle, cc); timeAxis(cc, size.h);
            const visible = candles.filter(p => indices.has(p.t) && window.RankChartAxis.validCandle(p));
            if (!visible.length) return;
            const layout=window.RankChartAxis.candleLayout(visible,p=>p.low,p=>p.high,p=>x(p.t),size.h,left,right);
            const cy=layout.y,width=layout.width;
            grid(cc,size.w,layout.minimum,layout.maximum,cy,false);
            boundaries(cc,layout.top,layout.bottom);
            cc.lineWidth=1;
            window.RankChartAxis.drawOhlc(cc, visible, p => x(p.t), cy, width);
            // 분봉에만 일봉 기준 이평(2026-11-24). 현물은 업종 일봉, 선물은 주간 연결선물 일봉(야간 봉은 다음 주간 거래일에 붙임).
            if (mode === 'minute') { const futuresTarget = selected.startsWith('futures');
                window.RankDayMa?.draw(cc, { target: futuresTarget ? `indexFutures:${selected}` : `index:${selected === 'kosdaq' ? 'kosdaq' : 'kospi'}`, night: futuresTarget,
                    candles: candles.filter(window.RankChartAxis.validCandle), visible, x: p => x(p.t), y: cy, left, right, top: layout.top, bottom: layout.bottom, redraw: requestDraw }); }
            cursor(cc, size.h); selection(cc, size.h);
            const hovered = visible.find(p => p.t === hover);
            if (hovered) valueBadge(cc, hovered.close, cy(hovered.close), '#000', size.h, hovered.close.toLocaleString('ko-KR'));
        }
        function paintStocks() {
            paintYSync();
            stockSelect.setChoices([['kospi','KOSPI'],['kosdaq','KOSDAQ'],['futures','KOSPI선물'],['futuresKosdaq','KOSDAQ선물']]);
            stockSelect.value=selected;
            stockSelect.title=stockSelect.selectedOptions[0]?.textContent || '시장 선택';
            const future=selected.startsWith('futures');
            paintTitle();
            window.RankChartAxis.candleLabel(candleArea, isTest && future ? (selected === 'futuresKosdaq' ? 'KOSDAQ150' : 'KOSPI200') + (mode==='day'?' 연결선물 (주야간)':' 선물 (주야간)') : (selected==='kosdaq'||selected==='futuresKosdaq'?'KOSDAQ':'KOSPI')+(future?' (현물)':''));
            candle.setAttribute('aria-label', isTest && future ? 'LS 지수선물 가격 캔들차트' : `${selected==='kosdaq'||selected==='futuresKosdaq'?'코스닥':'코스피'} 현물지수 캔들차트`);
            const program=panel.querySelector('[data-series="program"]');
            program.disabled=selected.startsWith('futures');
            program.title=selected.startsWith('futures')?'선물 프로그램 수급 미제공':'프로그램 표시 전환';
        }
        function choose(code) {
            if (selected === code) return;
            const restoreRange=mode==='minute'?window.RankChartAxis.minuteDomain():window.RankChartAxis.dailyDomain();
            selected = code; remember(); clearView(); paintStocks();
            panel.querySelector('.rank-selection-history-notice')?.remove();
            if(restoreRange && mode==='minute')todayOnly=restoreRange.first.slice(0,10)===window.RankChartAxis.sessionDay();
            void load(false,restoreRange).then(()=>{if(selected===code)return window.RankChartAxis.restoreHistoryRange(axisId,restoreRange);});
        }
        window[api('getMarketSupplyCandleDiagnostics')] = () => ({market:selected,mode,points:points.length,candles:candles.length,
            flowPoints:points.filter(p=>series.some(field=>Number.isFinite(p[field]))).length,
            visibleFlowPoints:geometry?.rows.filter(p=>series.some(field=>Number.isFinite(p[field]))).length || 0,
            validCandles:candles.filter(window.RankChartAxis.validCandle).length,
            visiblePoints:geometry?.rows.length || 0,visibleCandles:candles.filter(p=>geometry?.rows.some(row=>row.t===p.t) && window.RankChartAxis.validCandle(p)).length,
            first:points[0]?.t,last:points.at(-1)?.t,visibleFirst:geometry?.rows[0]?.t,visibleLast:geometry?.rows.at(-1)?.t,candleFirst:candles[0]?.t,candleLast:candles.at(-1)?.t,yMin:geometry?.min,yMax:geometry?.max,laneExtents:{...geometry?.extents}});
        async function loadCandles(requestedRange) {
            if(candleEnsureActive && !requestedRange)return;
            if(!showCandles)return;
            const domain=(mode==='minute'?window.RankChartAxis.minuteDomain():window.RankChartAxis.dailyDomain()) || {first:dayKey(Date.now()-180*86400000),last:dayKey(Date.now())};
            const from=(requestedRange?.first || (mode==='minute' && window.RankChartAxis.minuteRequestFirst?.(domain.first)) || domain.first).slice(0,10).replaceAll('-',''),to=(requestedRange?.last || domain.last).slice(0,10).replaceAll('-','');
            if(!/^\d{8}$/.test(from) || !/^\d{8}$/.test(to) || from>to)return;
            const market=selected==='kosdaq'||selected==='futuresKosdaq'?'kosdaq':'kospi';
            const futuresTest=isTest && selected.startsWith('futures');
            const key=`${futuresTest?selected:market}:${mode}:${from}:${to}`;
            if(requestedRange && candleRangeError)candleRangeKey='';
            if(key===candleRangeKey || key===candleRangePending)return;
            if(!requestedRange && [candleRangeKey,candleRangePending].some(have=>window.RankChartAxis.rangeCovers?.(have,key)))return;
            candleController?.abort();const current=candleController=new AbortController(),id=++candleRevision;
            candleRangePending=key;candleRangeError='';candleLoading=true;requestDraw();
            try{
                const url=futuresTest?`/api/ls-futures-test/candles?code=${selected}&mode=${mode}&from=${from}&to=${to}`:`/api/adr/candles?market=${market}&mode=${mode}&from=${from}&to=${to}`;
                const response=await (window.RankChartAxis.sharedFetch || window.RankChartCache?.fetch || fetch)(url,{signal:current.signal});
                const result=await response.json();
                if(!response.ok)throw new Error(result.error || '시장 가격 조회 실패');
                if(id!==candleRevision)return;
                const incoming=(result.points || []).filter(p=>Number.isFinite(p.t))
                    .map(p=>mode==='day'?{...p,t:Date.parse(dayKey(p.t)+'T00:00:00+09:00')}:p);
                candles=[...new Map([...candles,...incoming].map(p=>[p.t,p])).values()].sort((a,b)=>a.t-b.t);
                const timeline=new Map(incoming.map(p=>[p.t,{t:p.t}]));
                for(const point of points)timeline.set(point.t,point);
                const anchor=points[start]?.t;
                points=[...timeline.values()].sort((a,b)=>a.t-b.t);
                if(count!=null && anchor!=null)start=Math.max(0,points.findIndex(p=>p.t>=anchor));
                candleRangeError=result.partial?'가격 캔들 일부 구간만 조회됨':'';
                candleRangeKey=key;
                candleMessage=result.partial?'가격 캔들 일부 구간만 조회됨':incoming.some(window.RankChartAxis.validCandle)?'':'선택 기간의 가격 캔들 없음';
            }catch(error){
                if(error.name!=='AbortError' && id===candleRevision){candleRangeError=error.message;candleMessage=error.message;candleRangeKey=key;}
            }finally{
                if(id===candleRevision){candleRangePending='';candleLoading=false;setStatus();requestDraw();}
            }
        }
        window.RankChartAxis.registerHover(axisId,()=>mode,()=>hover,key=>{
            hover=geometry?.rows.find(p=>window.RankChartAxis.matchesHover(p.t,key,mode))?.t ?? null;
            info.hidden=true;draw();
        });
        let todayOnly = true;
        function recordCoverage(result, requestedDay) {
            if(mode==='day' && /^\d{4}-\d{2}-\d{2}$/.test(result.flow_coverage_first || '')){
                if(!flowCoverageFirst || result.flow_coverage_first<flowCoverageFirst)flowCoverageFirst=result.flow_coverage_first;
                return;
            }
            const date = result.date || (requestedDay ? `${requestedDay.slice(0,4)}-${requestedDay.slice(4,6)}-${requestedDay.slice(6,8)}` : '');
            const first = mode === 'minute' && !(isTest && selected.startsWith('futures')) && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date + ' 00:00'
                : (result.points || []).filter(p=>Number.isFinite(p.t) && (!(isTest && mode==='day') || ['individual','foreign','institution'].some(f=>Number.isFinite(p[f])))).map(p=>new Date(p.t+9*3600000).toISOString().slice(0,mode==='minute'?16:10).replace('T',' ')).sort()[0];
            if(first && (!flowCoverageFirst || first<flowCoverageFirst))flowCoverageFirst=first;
        }
        window.RankChartAxis.todayButton(panel,'[data-mode="minute"]',()=>mode,()=>{todayOnly=true;draw();void load();});
        // 과거 분봉 구간 보기(2026-11-21, RankChartAxis.showWindow): 분봉 커서는 날짜(YYYYMMDD)라 그 날짜부터 다시 받는다.
        function seek(day) {
            if (!selected) return;
            ++revision; controller?.abort(); loading = false; flowLoading = false;
            clearView(); todayOnly = false; cursor = day; hasMore = true;
        }
        async function load(append = false, restoreRange = null) {
            if(window.rankManagedChartRefresh && !window.rankChartRefreshStarted)return;
            const nextCursor = append && hasMore ? cursor : null;
            if (append && (loading || !nextCursor)) return;
            controller?.abort(); const current = controller = new AbortController(), id = ++revision;
            // 오늘이 든 범위만 다시 받는다(2026-11-22). 지난 구간은 쪽마다 같은 캔들(7~8월 1분봉 940KB)을 다시 받던 것을 막는다.
            // 더 불러오기(append)는 과거 쪽만 받으므로 지우지 않는다(2026-12-02 오라클 측정 6 · 8 · 9: 쪽마다 같은 지수선물 캔들 295KB를 다시 받았다).
            if(!append && !candleLoading && !(candleRangeKey.split(':')[3] < dayKey(Date.now()).replaceAll('-','')))candleRangeKey='';
            if (!selected) { loading = false; clearView(); chartMessage = '시장을 선택하세요.'; setStatus(); return; }
            const queryEndpoint = flowEndpoint(selected);
            if(append){window.RankChartAxis.showHistory();todayOnly=false;}
            loading = true; flowLoading=true; chartMessage = append ? '과거 수급 조회 중…' : '수급 조회 중…'; setStatus(); requestDraw();
            try {
                let firstResponse=true;
                const updateHistory=append || !historyLoaded;
                if(showCandles || mode==='minute')void loadCandles();
                do {
                const params = new URLSearchParams({ code: selected, mode, ...(mode === 'minute' && (queryEndpoint==='/api/market-supply/chart'||queryEndpoint==='/api/ls-futures-test/chart') ? {prices:'0'} : {}), ...(mode === 'day' || isTest && selected.startsWith('futures') ? { progressive: '1' } : {}), ...(append ? { cursor: nextCursor } : {}) });
                const result = await request(`${queryEndpoint}?${params}`, { signal: current.signal });
                if (id !== revision) return;
                const followLatest = start + Math.min(points.length, count ?? points.length) >= points.length, oldAnchor = points[start]?.t;
                recordCoverage(result, append ? nextCursor : '');
                const fresh = (result.points || []).filter(p => Number.isFinite(p.t));
                points = mergeFlow(points, fresh);
                {
                    candles = mergeByTime(candles, result.candles || []);
                }
                if (updateHistory) { cursor = result.cursor; hasMore = result.has_more === true; historyLoaded = true; }
                if(firstResponse && restoreRange && mode==='minute'){
                    const older=[];
                    // 구간의 날짜들을 3개씩 함께 받는다(2026-11-26 오라클 측정 6). 합치는 순서는 날짜 순서 그대로다.
                    const pastDays=restoreRange.days.filter(day=>{minuteDays.add(day);return day!==result.date;}),pastJobs=new Map();let nextPast=0,runningPast=0;
                    const startPast=()=>{while(nextPast<pastDays.length && runningPast<3){const day=pastDays[nextPast++],params=new URLSearchParams({code:selected,mode:'minute',cursor:day.replaceAll('-',''),...((queryEndpoint==='/api/market-supply/chart'||queryEndpoint==='/api/ls-futures-test/chart')?{prices:'0'}:{})});runningPast++;const task=request(`${queryEndpoint}?${params}`,{signal:current.signal}).finally(()=>{runningPast--;startPast();});task.catch(()=>{});pastJobs.set(day,task);}};
                    startPast();
                    for(const day of pastDays){
                        while(!pastJobs.has(day))await new Promise(r=>setTimeout(r,10));
                        const past=await pastJobs.get(day);
                        if(id!==revision)return;
                        recordCoverage(past,day.replaceAll('-',''));
                        points=mergeFlow(points,(past.points || []).filter(p=>Number.isFinite(p.t)));
                        candles=mergeByTime(candles,past.candles || []);
                        if(past.cursor && past.cursor<restoreRange.first.slice(0,10).replaceAll('-',''))older.push(past.cursor);
                    }
                    cursor=older.sort().at(-1) || null;hasMore=!!cursor;historyLoaded=true;
                }
                if (append && firstResponse) { start = 0; count = null; }
                if (!append && count != null) start = followLatest ? Math.max(0, points.length - count) : Math.max(0, points.findIndex(p => p.t >= oldAnchor));
                if (mode === 'minute') {
                    for (const point of fresh) minuteDays.add(dayKey(point.t));
                    if (append && nextCursor) minuteDays.add(`${nextCursor.slice(0,4)}-${nextCursor.slice(4,6)}-${nextCursor.slice(6,8)}`);
                }
                const hasFlow = points.some(point => series.some(field => Number.isFinite(point[field])));
                const periodPoints=!isTest && mode==='minute' && todayOnly?points.filter(p=>dayKey(p.t)===window.RankChartAxis.sessionDay()):points;
                const period = periodPoints.length ? `${dayKey(periodPoints[0].t)}${dayKey(periodPoints[0].t) === dayKey(periodPoints.at(-1).t) ? '' : ' ~ ' + dayKey(periodPoints.at(-1).t)}` : '당일 자료 없음';
                const message = mode === 'minute' ? `${period}` : `일별 순매수대금 · ${points.length.toLocaleString()}봉`;
                let warnings = (result.warnings || []).filter(text => !text.startsWith('1분마다 관측한 당일 누적 순매수대금'));
                if(combined && !(isTest && selected.startsWith('futures')))warnings.unshift(mode==='day'?'수급 출처: LS'+(selected.startsWith('futures')?'(주간 선물)':'(현물)'):selected.startsWith('futures')?'수급 출처: 한투(선물)':'수급 출처: 키움(현물)');
                if (!isTest) warnings = window.RankSupplyGuide?.loadingWarnings(panel, mode, warnings) || warnings;
                chartMessage = `${hasFlow ? message : '수급 기록 없음'}${warnings.length ? ` · ${warnings.join(' · ')}` : ''}${result.status?.error && result.date === dayKey(Date.now()) ? ` · ${result.status.error}` : ''}`;
                if(result.pending)chartMessage=hasFlow?`${chartMessage} · 추가 조회 중…`:'가격 수신 · 수급 조회 중…';
                window.setRankCardConnection?.(panel, !result.partial && !result.warnings?.some(text => /실패|오류/.test(text)));
                hover = null; info.hidden = true; setStatus();
                flowLoading=!!result.pending;requestDraw();
                if (showCandles || mode === 'minute') void loadCandles();
                publish();
                firstResponse=false;
                if (!result.pending) break;
                await new Promise(resolve=>setTimeout(resolve,400));
                if (id !== revision || current.signal.aborted) return;
                } while(true);
            } catch (error) {
                if (error.name === 'AbortError' || id !== revision) return;
                chartMessage = `${error.message}${points.length ? ' · 이전 데이터 표시' : ''}`; setStatus();
                window.setRankCardConnection?.(panel, false);
            }
            finally {
                if (id === revision) {
                    loading = false; flowLoading=false; requestDraw(); publish();
                    if (refreshPending && !refreshing && !drag) { refreshPending = false; void window[api('refreshRankMarketSupplyChart')](); }
                }
            }
        }
        window[api('refreshRankMarketSupplyChart')] = async () => {
            if(window.rankManagedChartRefresh && !window.rankChartRefreshStarted)return;
            if (drag || refreshing || loading) { refreshPending = true; return; }
            refreshing = true; refreshPending = false;
            try {
                configError = '';
                paintStocks(); await load();
            } catch (error) { configError = `시장 수급 조회 실패: ${error.message}`; setStatus(); }
            finally { refreshing = false; if (refreshPending && !drag) { refreshPending = false; void window[api('refreshRankMarketSupplyChart')](); } }
        };
        function zoom(factor, anchor = .5) {
            if (!points.length) return;
            const previous = Math.min(points.length, count ?? points.length);
            count = Math.min(points.length, Math.max(Math.min(10, points.length), Math.round(previous * factor)));
            start = Math.max(0, Math.min(points.length - count, Math.round(start + anchor * (previous - count)))); draw();
        }
        panel.querySelector('[aria-label="시장 수급 차트 확대"]').addEventListener('click', () => zoom(.5));
        panel.querySelector('[aria-label="시장 수급 차트 축소"]').addEventListener('click', () => zoom(2));
        slider.addEventListener('input', () => { start = Number(slider.value); draw(); });
        panel.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
            if (mode === button.dataset.mode) return;
            mode = button.dataset.mode; todayOnly=true;paintStocks();remember();clearView();
            panel.querySelectorAll('[data-mode]').forEach(b => { b.classList.toggle('active', b === button); b.setAttribute('aria-pressed', String(b === button)); });
            load();
        }));
        window.RankChartAxis.registerHistoryLoader(axisId,()=>load(true),()=>loading,()=>({identity:selected,coverageFirst:flowCoverageFirst,hasMore:hasMore,cursor,seek:mode==='minute'?seek:undefined,leaveWindow:mode==='minute'?()=>{if(selected){++revision;controller?.abort();loading=false;flowLoading=false;clearView();void load();}}:undefined,ensureRange:async target=>{candleEnsureActive=true;try{await loadCandles({first:target});if(candleRangeError)throw new Error(candleRangeError);}finally{candleEnsureActive=false;}}}));
        more.addEventListener('click', () => window.RankChartAxis.requestHistory(mode));
        panel.querySelectorAll('[data-series]').forEach(button => button.addEventListener('click', () => {
            const field = button.dataset.series;
            if (visibleSeries.has(field)) { if (visibleSeries.size === 1) return; visibleSeries.delete(field); } else visibleSeries.add(field);
            button.setAttribute('aria-pressed', String(visibleSeries.has(field))); draw();
        }));
        panel.querySelector('.concentration-candle-toggle').addEventListener('click', event => {
            showCandles = !showCandles; candleArea.hidden = !showCandles; event.currentTarget.setAttribute('aria-expanded', String(showCandles));
            if (showCandles) loadCandles(); else { candleMessage = ''; setStatus(); } resize();
        });
        [canvas, candle].forEach(c => {
            const offset = event => Math.max(geometry.left, Math.min(geometry.right, event.clientX - c.getBoundingClientRect().left));
            c.addEventListener('wheel', event => {
                if (!geometry?.rows.length || drag) return; event.preventDefault();
                zoom(event.deltaY < 0 ? .8 : 1.25, (offset(event) - geometry.left) / (geometry.right - geometry.left));
            }, { passive: false });
            c.addEventListener('pointerdown', event => {
                if (event.button !== 0 || !geometry?.rows.length) return;
                drag = { from: offset(event), to: offset(event), start, n: geometry.rows.length, surface: c };
                c.setPointerCapture(event.pointerId); hover = null; info.hidden = true;
            });
            c.addEventListener('pointermove', event => {
                if (!geometry?.rows.length) return;
                if (drag) { drag.to = offset(event); draw(); return; }
                const px = offset(event); hover = geometry.rows.reduce((a, b) => Math.abs(geometry.x(a.t) - px) < Math.abs(geometry.x(b.t) - px) ? a : b).t; draw();
            });
            c.addEventListener('pointerup', event => {
                if (!drag || drag.surface !== c) return;
                const previous = drag; previous.to = offset(event); drag = null;
                if (c.hasPointerCapture(event.pointerId)) c.releasePointerCapture(event.pointerId);
                if (Math.abs(previous.to - previous.from) > 10) {
                    if (previous.to < previous.from) { start = 0; count = null; }
                    const width = geometry.right - geometry.left;
                    window.RankChartAxis.selectViewport(axisId,
                        (previous.from - geometry.left) / width,
                        (previous.to - geometry.left) / width);
                }
                draw(); if (refreshPending) window[api('refreshRankMarketSupplyChart')]();
            });
            const cancel = () => { if (drag?.surface === c) { drag = null; draw(); if (refreshPending) window[api('refreshRankMarketSupplyChart')](); } };
            c.addEventListener('pointercancel', cancel); c.addEventListener('lostpointercapture', cancel);
            c.addEventListener('pointerleave', () => { if (!drag) { hover = null; info.hidden = true; draw(); } });
        });
        const reference = (document.getElementById('concentrationChartPanel') || document.getElementById('combinedConcentrationChartPanel')) || breadth;
        window[api('applyRankMarketSupplyCandleOpen')] = open => {
            showCandles=open===true;candleArea.hidden=!showCandles;
            panel.querySelector('.concentration-candle-toggle').setAttribute('aria-expanded',String(showCandles));
            if(showCandles)void loadCandles();else{candleMessage='';setStatus();}
            resize();
        };
        function resize() {
            const referenceCandles = reference.querySelector('.concentration-candle-area, .rank-adr-candle-area');
            const extra = referenceCandles && !referenceCandles.hidden ? referenceCandles.getBoundingClientRect().height : 0;
            const base = reference.getBoundingClientRect().height - extra;
            if (base <= 0) return;
            const controlExtra = Math.max(0, panel.querySelector('.rank-adr-controls').getBoundingClientRect().height - 40);
            panel.style.height = `${base + controlExtra + (showCandles ? 280 : 0)}px`; draw();
        }
        let resizeFrame = 0;
        function scheduleResize() {
            if (resizeFrame) return;
            resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); });
        }
        new ResizeObserver(scheduleResize).observe(reference); new ResizeObserver(scheduleResize).observe(canvas.parentElement);
        new ResizeObserver(scheduleResize).observe(panel.querySelector('.rank-adr-controls'));
        document.addEventListener('visibilitychange', () => { if (!document.hidden && !(mode === 'minute' && window.RankChartAxis?.skipMinuteRefresh?.())) window[api('refreshRankMarketSupplyChart')](); });
        document.addEventListener(eventName('rank-market-supply-restore'), event=>{const value=event.detail;if(value?.selected && ['kospi','kosdaq','futures','futuresKosdaq'].includes(value.selected)){selected=value.selected;paintStocks();remember();clearView();void load();}});
        window.addEventListener('online', window[api('refreshRankMarketSupplyChart')]);
        if(!window.rankIndependentClient && typeof window.rankMainCandleOpen==='boolean')window[api('applyRankMarketSupplyCandleOpen')](window.rankMainCandleOpen);
        paintStocks(); resize(); document.dispatchEvent(new Event(eventName('rank-market-supply-ready')));
        if (!window.rankIndependentClient && !window.rankManagedChartRefresh) window[api('refreshRankMarketSupplyChart')]();
    }
    // Trading tab column 3: two independent day+night futures market supply cards titled 시장 수급 (they replaced the combined cards).
    const initializeBoth = () => { initialize('test'); initialize('test', true); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeBoth, { once: true }); else initializeBoth();
})();
