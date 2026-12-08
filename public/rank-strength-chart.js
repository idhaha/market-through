(() => {
    'use strict';
    // 체결강도 카드(2026-12-07, docs/STRENGTH_CHART.md). 종목 선택은 다른 카드에 기대지 않고 쏠림율 카드와 같은 정책으로 직접 처리하며, 일봉 · 1분봉 체결강도(%)를 키움 자료로 그린다.
    // 다른 Rank 카드와 같은 공통 조작(공통 X축 · 호버 · 확대/축소 · 드래그 · 과거 더 불러오기 · 캔들 동기화 · 자동 갱신 · 출처 · i 안내)을 쓴다.
    // 메인 창만 만든다(독립창은 아직 없음). 값 필드는 `value`(체결강도 %), 시간은 일봉 YYYYMMDD · 분봉 YYYYMMDDHHMMSS 문자열이다.
    const ENDPOINT = '/api/strength/chart', AXIS = 'strength', PANEL_ID = 'rankStrengthChartPanel';
    const UP = '#e11d48', DOWN = '#2563eb', BASE = 100;
    function initialize() {
        if (window.rankIndependentClient || document.getElementById(PANEL_ID)) return;
        const anchor = document.getElementById('combinedConcentrationChartPanel') || document.getElementById('concentrationChartPanel');
        const row = anchor?.closest('.rank-chart-row');
        if (!row || !window.RankChartAxis) return;
        const panel = document.createElement('section');
        panel.id = PANEL_ID; panel.className = 'panel rank-adr-panel rank-strength-panel';
        panel.innerHTML = `<div class="concentration-chart-header"><h2>체결강도</h2><div class="concentration-stock-picker"><input role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="strengthStockSuggestions" class="concentration-stock-input strength-stock" type="text" placeholder="종목명 또는 코드" aria-label="체결강도 종목명 또는 종목코드 입력 후 Enter" autocomplete="off"><div id="strengthStockSuggestions" role="listbox" hidden></div></div></div><div class="rank-adr-controls"><button type="button" data-mode="day" class="active">일</button><button type="button" data-mode="minute">1분봉</button><button type="button" data-more class="concentration-icon-button" aria-label="체결강도 과거 추가조회" title="과거 데이터 더 불러오기" disabled>▥+</button><button type="button" class="concentration-candle-toggle" aria-expanded="false">캔들차트</button><output class="strength-latest" aria-label="현재 체결강도">—</output></div><div class="turnover-hover-info" aria-live="off"></div><div class="rank-adr-area"><canvas role="img" aria-label="체결강도 차트"></canvas><div class="concentration-tooltip" hidden></div></div><div class="rank-adr-candle-area" hidden><canvas role="img" aria-label="선택 종목 캔들차트"></canvas></div><div class="concentration-chart-footer rank-adr-zoom"><input type="range" min="0" max="0" value="0" aria-label="체결강도 과거 구간 이동" disabled><div class="concentration-controls"><button type="button" aria-label="체결강도 차트 축소">−</button><button type="button" aria-label="체결강도 차트 확대">+</button></div></div><p role="status" class="rank-adr-status"></p>`;
        row.append(panel);
        window.RankSupplyGuide?.attach(panel, 'strength', 'kiwoom');
        const canvas = panel.querySelector('.rank-adr-area canvas'), ctx = canvas.getContext('2d');
        const candleArea = panel.querySelector('.rank-adr-candle-area'), candle = candleArea.querySelector('canvas'), cc = candle.getContext('2d');
        const tip = panel.querySelector('.turnover-hover-info'), status = panel.querySelector('[role="status"]'), slider = panel.querySelector('input[type="range"]');
        const stockInput = panel.querySelector('.strength-stock'), suggestions = panel.querySelector('#strengthStockSuggestions'), latestOutput = panel.querySelector('.strength-latest');
        const [out, into] = panel.querySelectorAll('.concentration-controls button');
        const moreButton = panel.querySelector('[data-more]'), candleButton = panel.querySelector('.concentration-candle-toggle');
        const moreIcon = document.querySelector('#concentrationMore svg'); if (moreIcon) moreButton.replaceChildren(moreIcon.cloneNode(true));
        // 'YYYYMMDDHHMMSS' → 한국 시각 epoch(ms). 일봉 이평(RankDayMa)이 봉 시각을 ms로 읽는다.
        const msCache = new Map();
        const msOf = t => { let v = msCache.get(t); if (v === undefined) { const s = String(t); v = Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10) || '00'}:${s.slice(10, 12) || '00'}:00+09:00`); if (msCache.size > 20000) msCache.clear(); msCache.set(t, v); } return v; };
        const clockOf = t => `${String(t).slice(8, 10)}:${String(t).slice(10, 12)}`;
        const dayText = t => `${String(t).slice(0, 4)}-${String(t).slice(4, 6)}-${String(t).slice(6, 8)}`;

        let selection = null, mode = 'day', data = new Map(), dates = [], start = 0, count = null, hover = null, geometry = null, drag = null;
        let cursor = null, loading = false, controller = null, refreshPending = false, todayOnly = true, pollTimer = 0, request = 0;
        let priceController = null, priceCursor = null, priceBusy = false, priceKey = '', windowBase = '';
        const priceIdentity = () => `${selection?.code}:${mode}:${windowBase}`;

        function mergeRows(rows) {
            for (const row of rows) { const old = data.get(row.time); data.set(row.time, { ...old, ...row }); }
            dates = [...data.keys()].sort();
        }
        function clearData() {
            controller?.abort(); priceController?.abort(); clearTimeout(pollTimer);
            data = new Map(); dates = []; start = 0; count = null; hover = null; cursor = null; priceCursor = null; priceKey = ''; windowBase = ''; loading = false; priceBusy = false;
            tip.hidden = true; moreButton.disabled = true; latestOutput.textContent = '—'; latestOutput.style.color = '';
        }
        // ---- 가격 캔들: 쏠림율 카드와 같은 /api/concentration-chart(prices_only) 한 벌을 쓴다(키움).
        async function loadPrices(append = false) {
            if (!selection || candleArea.hidden) return;
            const identity = priceIdentity();
            if (append && !priceCursor) return;
            if (priceBusy && identity === priceKey && !append) return;
            if (identity !== priceKey) { priceKey = identity; priceCursor = null; }
            priceController?.abort(); const current = priceController = new AbortController(); priceBusy = true; draw();
            try {
                const response = await (window.RankChartCache?.fetch || fetch)('/api/concentration-chart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
                    body: JSON.stringify({ code: selection.code, mode, interval: 1, prices_only: true, cursor: append ? priceCursor : null, ...(!append && windowBase && mode === 'minute' ? { base_dt: windowBase } : {}) }) });
                const result = await response.json();
                if (current !== priceController || identity !== priceIdentity()) return;
                if (!response.ok || !result.success) throw new Error(result.error || '캔들 조회 실패');
                const firstFresh = result.points?.[0]?.time, olderPrice = !append && firstFresh && [...data.values()].some(p => Number.isFinite(p.close) && p.time < firstFresh);
                if (!olderPrice) priceCursor = result.has_more ? result.cursor : null;
                mergeRows((result.points || []).filter(p => [p.stock_open, p.stock_high, p.stock_low, p.stock_price].every(Number.isFinite))
                    .map(p => ({ time: String(p.time), open: p.stock_open, high: p.stock_high, low: p.stock_low, close: p.stock_price })));
            } catch (error) { if (error.name !== 'AbortError' && current === priceController) candle.title = error.message; }
            finally { if (current === priceController) { priceBusy = false; moreButton.disabled = !(cursor || priceCursor); draw(); } }
        }
        // ---- 체결강도 조회. 분봉이 채워지는 중(pending)이면 몇 초 뒤 다시 받는다.
        async function load(more = false) {
            if (window.rankManagedChartRefresh && !window.rankChartRefreshStarted) return;
            if (!selection) { status.textContent = '종목을 고르면 체결강도를 보여 줍니다.'; draw(); return; }
            // 과거 구간 보기 중에는 자동 갱신이 오늘 흐름을 받아 섞지 않는다(다른 분봉 카드와 같다).
            if (!more && windowBase) return;
            if (loading || more && !cursor) { if (more && !cursor && priceCursor) void loadPrices(true); return; }
            if (drag) { refreshPending = true; return; }
            if (more) { window.RankChartAxis.showHistory(); todayOnly = false; }
            refreshPending = false; loading = true; moreButton.disabled = true; clearTimeout(pollTimer);
            void loadPrices(more && !!priceCursor);
            const current = controller = new AbortController(), id = ++request, code = selection.code, activeMode = mode;
            const anchorTime = dates[start], followLatest = start + (count ?? dates.length) >= dates.length;
            status.textContent = '체결강도 조회 중'; draw();
            try {
                const response = await (window.RankChartCache?.fetch || fetch)(`${ENDPOINT}?code=${encodeURIComponent(code)}&mode=${mode}${more ? '&cursor=' + encodeURIComponent(cursor) : ''}`, { signal: current.signal });
                const result = await response.json();
                if (id !== request || code !== selection?.code || activeMode !== mode) return;
                if (!response.ok || result.success === false) throw new Error(result.error || '체결강도 조회 실패');
                mergeRows((result.points || []).map(p => ({ ...p })));
                if (more || !cursor) cursor = result.has_more ? result.cursor : null;
                if (more) { start = 0; count = null; }
                else if (count != null) start = followLatest ? Math.max(0, dates.length - count) : Math.max(0, dates.findIndex(t => t >= anchorTime));
                hover = null; tip.hidden = true;
                const raw = [...(result.warnings || [])];
                if (result.pending && result.progress) raw.push(`분봉 채우는 중 ${result.progress.done}/${result.progress.total}분`);
                const warnings = window.RankSupplyGuide?.loadingWarnings(panel, mode, raw) || raw;
                status.textContent = [dates.length ? `${dayText(dates[0])} ~ ${dayText(dates.at(-1))}` : '데이터 없음', ...warnings].join(' · ');
                window.setRankCardConnection?.(panel, !warnings.some(text => /실패|오류|중단/.test(text)));
                if (result.pending && !more && mode === 'minute') pollTimer = setTimeout(() => { if (!document.hidden) void load(); else pollTimer = setTimeout(() => void load(), 15000); }, 6000);
            } catch (error) {
                if (error.name !== 'AbortError') { status.textContent = `${error.message}${dates.length ? ' · 이전 데이터 표시' : ''} · 다음 갱신 때 재시도`; window.setRankCardConnection?.(panel, false); }
            } finally {
                if (id === request) { loading = false; moreButton.disabled = !(cursor || priceCursor); draw(); if (refreshPending) { refreshPending = false; void load(); } }
            }
        }
        // ---- 그리기
        function surface(c, context) {
            const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
            c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); context.setTransform(dpr, 0, 0, dpr, 0, 0); context.clearRect(0, 0, w, h);
            context.font = '12px Inter, sans-serif'; return { w, h };
        }
        let drawPending = null;
        function requestDraw() {
            if (drawPending) return;
            const run = () => { drawPending = null; draw(); };
            drawPending = typeof requestAnimationFrame === 'function' && !document.hidden ? { frame: requestAnimationFrame(run) } : { timer: setTimeout(run, 16) };
        }
        window.RankChartAxis.registerHover(AXIS, () => mode, () => hover, key => {
            hover = geometry?.visible.find(t => window.RankChartAxis.matchesHover(t, key, mode)) ?? null; tip.hidden = true; draw();
        });
        const valueOf = t => data.get(t)?.value;
        const rateText = v => `${v.toFixed(2)}%`;
        const fmt = n => Number.isFinite(n) ? Math.round(n).toLocaleString('ko-KR') : '—';
        function renderHoverInfo() {
            if (hover == null) { tip.hidden = true; return; }
            const p = data.get(hover) || {}, label = document.createElement('span');
            label.textContent = '체결강도'; label.style.color = Number.isFinite(p.value) ? (p.value >= BASE ? UP : DOWN) : '';
            const parts = [mode === 'minute' ? `${dayText(hover)} ${clockOf(hover)}` : dayText(hover), ' · ', label, Number.isFinite(p.value) ? ` ${rateText(p.value)}` : ' —'];
            if (mode === 'day' && Number.isFinite(p.buy)) parts.push(` (매수 ${fmt(p.buy)} / 매도 ${fmt(p.sell)}주)`);
            if (mode === 'minute' && Number.isFinite(p.volume)) parts.push(` (누적 ${fmt(p.volume)}주)`);
            if (Number.isFinite(p.close)) parts.push(` · 종가 ${fmt(p.close)}`);
            else if (Number.isFinite(p.price)) parts.push(` · 현재가 ${fmt(p.price)}`);
            tip.replaceChildren(...parts.map(part => typeof part === 'string' ? document.createTextNode(part) : part)); tip.hidden = false;
        }
        function drawHoverValue(context, graph, value, label, color) {
            const py = graph.y(value), badgeY = Math.max(graph.top + 10, Math.min(graph.bottom - 10, py));
            context.save(); context.lineWidth = 1; context.strokeStyle = color; context.setLineDash([3, 3]);
            context.beginPath(); context.moveTo(graph.left, py); context.lineTo(graph.right, py); context.stroke(); context.setLineDash([]);
            context.font = 'bold 11px Arial'; context.fillStyle = color;
            const badgeWidth = context.measureText(label).width + 12, badgeX = Math.max(0, context.canvas.clientWidth - badgeWidth - 4);
            context.fillRect(badgeX, badgeY - 10, badgeWidth, 20);
            context.fillStyle = '#fff'; context.textAlign = 'left'; context.textBaseline = 'middle'; context.fillText(label, badgeX + 6, badgeY); context.restore();
        }
        function drawDrag(context, top, bottom) {
            if (!drag) return;
            context.fillStyle = drag.endX >= drag.startX ? 'rgba(51,154,240,.14)' : 'rgba(225,29,72,.10)';
            context.fillRect(Math.min(drag.startX, drag.endX), top, Math.abs(drag.endX - drag.startX), bottom - top);
        }
        function draw() {
            if (drawPending) { if (drawPending.frame) cancelAnimationFrame(drawPending.frame); else clearTimeout(drawPending.timer); drawPending = null; }
            renderHoverInfo();
            window.RankChartAxis.loadingBar(canvas.parentElement, loading, '체결강도');
            window.RankChartAxis.loadingBar(candleArea, priceBusy, '캔들');
            window.RankChartAxis.candleLabel(candleArea, selection?.name || '');
            { const view = window.RankChartAxis.sharedRange(AXIS, dates, t => t, mode, start, count, draw); start = view.start; count = view.count; }
            const n = Math.min(dates.length, count ?? dates.length); start = Math.max(0, Math.min(start, dates.length - n));
            const visible = dates.slice(start, start + n), indices = new Map(visible.map((t, i) => [t, i]));
            slider.max = String(dates.length - n); slider.value = String(start); slider.disabled = n >= dates.length;
            window.RankChartAxis.updateSlider(AXIS, slider);
            into.disabled = n <= 10; out.disabled = n >= dates.length;
            const { w, h } = surface(canvas, ctx), left = 16, top = 10, bottom = h - 34;
            const rows = visible.map(t => data.get(t)).filter(Boolean);
            const strengths = rows.filter(p => Number.isFinite(p.value));
            const selectedCandles = rows.filter(window.RankChartAxis.validCandle);
            const highestCandle = selectedCandles.reduce((highest, p) => Math.max(highest, p.high), 0);
            const candleAxisWidth = candleArea.hidden || !selectedCandles.length ? 0 : ctx.measureText(Math.round(highestCandle).toLocaleString('ko-KR')).width;
            const right = w - Math.max(58, candleAxisWidth + 18);
            if (right <= left || bottom <= top) return;
            const sessionX = window.RankChartAxis.sessionX(visible, t => t, left, right, mode === 'minute', mode === 'day');
            const x = t => sessionX ? sessionX(t) : left + indices.get(t) / Math.max(1, n - 1) * (right - left);
            const values = strengths.map(p => p.value);
            // 세로 범위: 보이는 값과 기준선 100을 모두 담고 위아래 8% 여유를 둔다.
            const lo0 = Math.min(BASE, ...values), hi0 = Math.max(BASE, ...values), pad = Math.max(2, (hi0 - lo0) * .08);
            const low = Math.max(0, lo0 - pad), high = hi0 + pad, y = v => bottom - (v - low) / Math.max(1e-9, high - low) * (bottom - top);
            const style = getComputedStyle(panel), muted = style.getPropertyValue('--text-muted').trim(), border = '#b8c1cc';
            ctx.textAlign = 'right'; ctx.fillStyle = muted;
            const step = [1, 2, 5, 10, 20, 50, 100].find(s => (high - low) / s <= 6) || 100;
            for (let v = Math.ceil(low / step) * step; v <= high; v += step) {
                ctx.strokeStyle = border; ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(right, y(v)); ctx.stroke();
                ctx.textAlign = 'right'; ctx.fillStyle = muted; ctx.fillText(`${Math.round(v * 10) / 10}%`, w - 4, y(v) + 4);
            }
            ctx.setLineDash([]);
            const ticks = window.RankChartAxis.eightTick(ctx, window.RankChartAxis.ticks(ctx, visible, t => t, x, left, right, mode), left, right, mode === 'minute', window.RankChartAxis.sessionStartLabel(visible, t => t));
            function axis(context, height) { context.font = '12px Inter, sans-serif'; context.fillStyle = muted; context.textAlign = 'center'; ticks.forEach(({ label, labelX }) => context.fillText(label, labelX, height - 8)); }
            const boundaryXs = [];
            visible.forEach((t, i) => {
                const length = mode === 'minute' ? 8 : 6;
                if (i && String(t).slice(0, length) !== String(visible[i - 1]).slice(0, length) && (!boundaryXs.length || x(t) - boundaryXs.at(-1) >= 32)) boundaryXs.push(x(t));
            });
            function boundaries(context, upper, lower) {
                if (mode === 'minute') { window.RankChartAxis.drawDayBoundaries(context, left, right, upper, lower); return; }
                context.save(); context.strokeStyle = '#b8c1cc'; context.lineWidth = 1; context.setLineDash([3, 5]);
                boundaryXs.forEach(px => { context.beginPath(); context.moveTo(px, upper); context.lineTo(px, lower); context.stroke(); }); context.restore();
            }
            boundaries(ctx, top, bottom); axis(ctx, h);
            // 기준선 100(매수 · 매도 균형).
            ctx.save(); ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(left, y(BASE)); ctx.lineTo(right, y(BASE)); ctx.stroke(); ctx.restore();
            // 선: 100 위는 빨강, 아래는 파랑. 분봉은 날짜가 바뀌면 끊는다.
            const path = new Path2D(); let connected = false, previousDay = null;
            strengths.forEach(p => {
                const day = String(p.time).slice(0, 8);
                if (!connected || mode === 'minute' && previousDay !== day) path.moveTo(x(p.time), y(p.value)); else path.lineTo(x(p.time), y(p.value));
                connected = true; previousDay = day;
            });
            const split = Math.max(top, Math.min(bottom, y(BASE)));
            for (const [color, clipTop, clipBottom] of [[UP, top, split], [DOWN, split, bottom]]) {
                ctx.save(); ctx.beginPath(); ctx.rect(left, clipTop, right - left, Math.max(0, clipBottom - clipTop)); ctx.clip();
                ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(path); ctx.restore();
            }
            if (strengths.length === 1) { ctx.beginPath(); ctx.arc(x(strengths[0].time), y(strengths[0].value), 3, 0, Math.PI * 2); ctx.fillStyle = strengths[0].value >= BASE ? UP : DOWN; ctx.fill(); }
            const latest = [...data.values()].filter(p => Number.isFinite(p.value)).sort((a, b) => a.time.localeCompare(b.time)).at(-1);
            if (latest && indices.has(latest.time)) { ctx.fillStyle = '#f97316'; ctx.beginPath(); ctx.arc(x(latest.time), y(latest.value), 4, 0, Math.PI * 2); ctx.fill(); }
            latestOutput.textContent = latest ? rateText(latest.value) : '—';
            latestOutput.style.color = latest ? (latest.value >= BASE ? UP : DOWN) : '';
            latestOutput.title = latest ? `${mode === 'minute' ? dayText(latest.time) + ' ' + clockOf(latest.time) : dayText(latest.time)} 기준` : '관측값 없음';
            ctx.lineWidth = 1;
            geometry = { visible, x, left, right, top, bottom };
            drawDrag(ctx, top, bottom);
            if (hover && indices.has(hover)) {
                ctx.strokeStyle = '#000'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x(hover), top); ctx.lineTo(x(hover), bottom); ctx.stroke(); ctx.setLineDash([]);
                const v = valueOf(hover); if (Number.isFinite(v)) drawHoverValue(ctx, { left, right, top, bottom, y }, v, rateText(v), v >= BASE ? UP : DOWN);
            }
            if (candleArea.hidden) return;
            const size = surface(candle, cc); axis(cc, size.h);
            if (!selectedCandles.length) return;
            const layout = window.RankChartAxis.candleLayout(selectedCandles, p => p.low, p => p.high, p => x(p.time), size.h, left, right);
            const lo = layout.minimum, hi = layout.maximum, cy = layout.y, cw = layout.width;
            for (let i = 0; i < 5; i++) { const v = lo + (hi - lo) * i / 4; cc.fillStyle = muted; cc.textAlign = 'right'; cc.fillText(Math.round(v).toLocaleString('ko-KR'), size.w - 4, cy(v) + 4); cc.strokeStyle = border; cc.setLineDash([3, 5]); cc.beginPath(); cc.moveTo(left, cy(v)); cc.lineTo(right, cy(v)); cc.stroke(); }
            cc.setLineDash([]); boundaries(cc, layout.top, layout.bottom); cc.lineWidth = 1;
            window.RankChartAxis.drawOhlc(cc, selectedCandles, p => x(p.time), cy, cw);
            // 분봉에만 일봉 기준 이평(docs/MINUTE_DAILY_MA.md): 선택 종목의 통합 일봉(키움 저장본).
            if (mode === 'minute' && selection) window.RankDayMa?.draw(cc, { target: `stock:${selection.code}`, candles: [...data.values()].filter(window.RankChartAxis.validCandle), visible: selectedCandles,
                time: p => msOf(p.time), x: p => x(p.time), y: cy, left, right, top: layout.top, bottom: layout.bottom, redraw: requestDraw });
            if (hover && indices.has(hover)) { cc.strokeStyle = '#000'; cc.setLineDash([3, 3]); cc.beginPath(); cc.moveTo(x(hover), layout.top); cc.lineTo(x(hover), layout.bottom); cc.stroke(); cc.setLineDash([]); }
            const close = selectedCandles.find(p => p.time === hover)?.close;
            if (hover && Number.isFinite(close)) drawHoverValue(cc, { left, right, top: layout.top, bottom: layout.bottom, y: cy }, close, close.toLocaleString('ko-KR'), '#000');
            drawDrag(cc, layout.top, layout.bottom);
        }
        // ---- 공통 조작
        function setMode(next) {
            if (loading || mode === next) return;
            mode = next; todayOnly = true; clearData();
            panel.querySelectorAll('[data-mode]').forEach(el => el.classList.toggle('active', el.dataset.mode === mode));
            canvas.setAttribute('aria-label', `${mode === 'minute' ? '당일 1분 누적' : '일별'} 체결강도 차트`);
            void load();
        }
        panel.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
        window.RankChartAxis.todayButton(panel, '[data-mode="minute"]', () => mode, () => { todayOnly = true; draw(); void load(); });
        // 과거 분봉 구간 보기(RankChartAxis.showWindow): 구간 끝 날짜(YYYYMMDD)로 바로 가 그 날 또는 그 앞 저장일부터 받는다. 구간을 끝내면 오늘 흐름으로 돌아온다.
        function seek(day) { clearData(); todayOnly = false; windowBase = day; cursor = day; moreButton.disabled = false; draw(); }
        function leaveWindow() { clearData(); todayOnly = true; void load(); }
        window.RankChartAxis.registerHistoryLoader(AXIS, () => load(true), () => loading,
            () => ({ hasMore: !!cursor, cursor, identity: `${selection?.code}:${mode}`, seek: mode === 'minute' ? seek : undefined, leaveWindow: mode === 'minute' ? leaveWindow : undefined }));
        moreButton.addEventListener('click', () => window.RankChartAxis.requestHistory(mode));
        window.refreshRankStrengthChart = () => load();
        window.getRankStrengthState = () => ({ mode, selection, points: [...data.values()], cursor, loading, todayOnly });
        window.getRankStrengthCandleOpen = () => !candleArea.hidden;
        window.applyRankStrengthCandleOpen = open => {
            if (candleArea.hidden === (open !== true)) return;
            candleArea.hidden = open !== true; if (open === true) void loadPrices();
            candleButton.setAttribute('aria-expanded', String(!candleArea.hidden)); resize();
        };
        candleButton.addEventListener('click', () => {
            window.applyRankStrengthCandleOpen(candleArea.hidden);
            if (!window.rankCandleSyncing && typeof saveAppData === 'function') saveAppData();
        });
        function zoom(factor, anchorRatio = .5) {
            if (!dates.length) return;
            const n = Math.min(dates.length, count ?? dates.length);
            count = Math.min(dates.length, Math.max(Math.min(10, dates.length), Math.round(n * factor)));
            start = Math.max(0, Math.min(dates.length - count, Math.round(start + anchorRatio * (n - count)))); hover = null; tip.hidden = true; draw();
        }
        into.addEventListener('click', () => zoom(.5)); out.addEventListener('click', () => zoom(2)); slider.addEventListener('input', () => { start = Number(slider.value); draw(); });
        [canvas, candle].forEach(c => {
            c.addEventListener('wheel', event => {
                if (!geometry?.visible.length || drag || !event.deltaY) return;
                const px = event.clientX - c.getBoundingClientRect().left; if (px < geometry.left || px > geometry.right) return;
                event.preventDefault(); zoom(event.deltaY < 0 ? .8 : 1.25, (px - geometry.left) / (geometry.right - geometry.left));
            }, { passive: false });
            const offset = event => Math.max(geometry.left, Math.min(geometry.right, event.clientX - c.getBoundingClientRect().left));
            c.addEventListener('pointerdown', event => {
                if (event.button !== 0 || drag || !geometry?.visible.length) return;
                const rect = c.getBoundingClientRect(), px = event.clientX - rect.left, py = event.clientY - rect.top;
                const upper = c === canvas ? geometry.top : 16, lower = c === canvas ? geometry.bottom : c.clientHeight - 28;
                if (px < geometry.left || px > geometry.right || py < upper || py > lower) return;
                drag = { surface: c, id: event.pointerId, startX: offset(event), endX: offset(event) };
                hover = null; tip.hidden = true; c.setPointerCapture(event.pointerId); draw();
            });
            c.addEventListener('pointermove', event => { if (drag?.surface === c && drag.id === event.pointerId) { drag.endX = offset(event); draw(); } });
            c.addEventListener('pointerup', event => {
                if (drag?.surface !== c || drag.id !== event.pointerId) return;
                const previous = drag; previous.endX = offset(event); drag = null;
                if (c.hasPointerCapture(event.pointerId)) c.releasePointerCapture(event.pointerId);
                if (Math.abs(previous.endX - previous.startX) > 10) {
                    if (previous.endX < previous.startX) { start = 0; count = null; }
                    window.RankChartAxis.selectViewport(AXIS, (previous.startX - geometry.left) / (geometry.right - geometry.left), (previous.endX - geometry.left) / (geometry.right - geometry.left));
                }
                draw(); if (refreshPending) void load();
            });
            const cancel = () => { if (drag?.surface === c) { drag = null; draw(); if (refreshPending) void load(); } };
            c.addEventListener('pointercancel', cancel); c.addEventListener('lostpointercapture', cancel);
            c.addEventListener('mousemove', event => {
                if (drag || !geometry?.visible.length) return;
                const px = event.clientX - c.getBoundingClientRect().left; if (px < geometry.left || px > geometry.right) return;
                hover = geometry.visible.reduce((a, b) => Math.abs(geometry.x(a) - px) < Math.abs(geometry.x(b) - px) ? a : b); draw();
            });
            c.addEventListener('mouseleave', () => { hover = null; tip.hidden = true; draw(); });
        });
        // 높이: 쏠림율 카드에서 캔들 영역을 뺀 높이(다른 카드와 같은 기준).
        function resize() {
            const reference = anchor.querySelector('.concentration-candle-area');
            const size = anchor.getBoundingClientRect().height - (reference && !reference.hidden ? reference.getBoundingClientRect().height : 0);
            panel.style.height = `${(size > 0 ? size : 450) + (candleArea.hidden ? 0 : 280)}px`; draw();
        }
        let resizeFrame = 0;
        const scheduleResize = () => { if (resizeFrame) return; resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); }); };
        new ResizeObserver(scheduleResize).observe(anchor); new ResizeObserver(scheduleResize).observe(canvas.parentElement);
        // ---- 종목: 다른 카드에 기대지 않고 쏠림율 카드와 같은 정책을 직접 적용한다(2026-12-08).
        // 순위 테이블 · 종목수급 · 선물수급 · 쏠림율에서 고르면 따라가고, 여기서 고르면 'rank-concentration-selection'(카드에서 종목을 골랐다)을 보내 다른 카드가 따라간다.
        // 마지막으로 고른 종목은 쏠림율 카드와 같은 저장 자리를 쓰고, 서버 화면 설정의 선택은 applyRankStrengthSelection으로 받는다.
        const selectionKey = 'combinedConcentrationSelectedStockV1';
        const validStock = stock => !!stock && /^[0-9A-Za-z]{6}$/.test(stock.code || '') && typeof stock.name === 'string' && !!stock.name.trim();
        function select(stock) {
            if (!validStock(stock) || selection?.code === stock.code) return;
            selection = { code: stock.code, name: stock.name };
            stockInput.value = selection.name; stockInput.title = `${selection.name} (${selection.code})`;
            try { localStorage.setItem(selectionKey, JSON.stringify(selection)); } catch {}
            clearData(); draw(); void load();
        }
        function choose(stock) {
            lookupVersion++; hideSuggestions();
            if (!validStock(stock)) return;
            select(stock); stockInput.value = selection.name;
            document.dispatchEvent(new CustomEvent('rank-concentration-selection', { detail: { source: AXIS, stock } }));
        }
        window.applyRankStrengthSelection = select;
        document.addEventListener('rank-concentration-selection', event => select(event.detail?.stock));
        document.addEventListener('rank-stock-supply-selection', event => select(event.detail?.stock));
        const rankTab = document.getElementById('tab_rank');
        const rowStock = row => ({ code: row.dataset.chartCode, name: decodeURIComponent(row.dataset.chartName), market: row.dataset.chartMarket });
        rankTab?.addEventListener('click', event => { const row = event.target.closest('tr[data-chart-code]'); if (row) select(rowStock(row)); });
        rankTab?.addEventListener('keydown', event => { const row = event.target.closest('tr[data-chart-code]'); if (row && ['Enter', ' '].includes(event.key)) { event.preventDefault(); select(rowStock(row)); } });
        // ---- 종목 입력: 쏠림율 카드와 같은 검색(자동완성 · 방향키 · Enter · 한글 조합).
        let lookupVersion = 0, suggestionVersion = 0, suggestionTimer = 0, suggestionRows = [], activeSuggestion = -1, lastQuery = null;
        function hideSuggestions() {
            suggestionVersion++; clearTimeout(suggestionTimer); suggestions.hidden = true;
            stockInput.setAttribute('aria-expanded', 'false'); stockInput.removeAttribute('aria-activedescendant');
            suggestionRows = []; activeSuggestion = -1; lastQuery = null;
        }
        function highlight(index) {
            activeSuggestion = index;
            [...suggestions.children].forEach((item, i) => item.setAttribute('aria-selected', String(i === index)));
            const item = suggestions.children[index];
            if (item) { stockInput.setAttribute('aria-activedescendant', item.id); item.scrollIntoView({ block: 'nearest' }); }
        }
        const typed = () => stockInput.value.replace(/[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff]/g, '').trim();
        const lookup = async url => {
            const response = await (window.RankChartCache?.fetch || fetch)(url), result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || '종목 검색 실패');
            return result;
        };
        stockInput.addEventListener('input', () => {
            const query = typed();
            if (query === lastQuery) return;
            lookupVersion++; hideSuggestions();
            const version = suggestionVersion;
            if (!query) return;
            lastQuery = query;
            suggestionTimer = setTimeout(async () => {
                try {
                    const result = await lookup(`/api/concentration-stocks?q=${encodeURIComponent(query)}`);
                    if (version !== suggestionVersion || typed() !== query || document.activeElement !== stockInput) return;
                    suggestionRows = result.stocks || []; suggestions.replaceChildren();
                    suggestionRows.forEach((stock, i) => {
                        const item = document.createElement('div'); item.id = `strength-stock-suggestion-${i}`;
                        item.setAttribute('role', 'option'); item.setAttribute('aria-selected', 'false');
                        item.textContent = `${stock.name} (${stock.code}) · ${stock.etf ? 'ETF' : stock.market === 'K' ? '코스피' : '코스닥'}`;
                        item.addEventListener('mousedown', event => { event.preventDefault(); choose(stock); });
                        suggestions.appendChild(item);
                    });
                    suggestions.hidden = !suggestionRows.length; stockInput.setAttribute('aria-expanded', String(!suggestions.hidden));
                } catch (error) { if (version === suggestionVersion) { lastQuery = null; status.textContent = error.message; } }
            }, 120);
        });
        stockInput.addEventListener('compositionupdate', () => requestAnimationFrame(() => { if (document.activeElement === stockInput) stockInput.dispatchEvent(new Event('input')); }));
        stockInput.addEventListener('compositionend', () => stockInput.dispatchEvent(new Event('input')));
        stockInput.addEventListener('blur', () => { hideSuggestions(); stockInput.value = selection?.name || ''; });
        stockInput.addEventListener('keydown', async event => {
            if (event.isComposing && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            if (event.key === 'Escape') { hideSuggestions(); return; }
            if (!suggestions.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
                event.preventDefault();
                highlight(activeSuggestion < 0 ? (event.key === 'ArrowDown' ? 0 : suggestionRows.length - 1) : (activeSuggestion + (event.key === 'ArrowDown' ? 1 : -1) + suggestionRows.length) % suggestionRows.length);
                return;
            }
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (!suggestions.hidden && activeSuggestion >= 0) { choose(suggestionRows[activeSuggestion]); return; }
            const query = stockInput.value.trim(), version = ++lookupVersion;
            if (!query) { status.textContent = '종목명 또는 종목코드를 입력하세요.'; return; }
            try {
                const result = await lookup(`/api/concentration-stock?q=${encodeURIComponent(query)}`);
                if (version === lookupVersion && stockInput.value.trim() === query) choose(result.stock);
            } catch (error) { if (version === lookupVersion) status.textContent = error.message; }
        });
        try { select(JSON.parse(localStorage.getItem(selectionKey) || 'null')); } catch {}
        if (typeof window.rankMainCandleOpen === 'boolean') window.applyRankStrengthCandleOpen(window.rankMainCandleOpen);
        resize();
        if (!window.rankManagedChartRefresh) void load();
    }
    const mount = () => initialize();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true }); else mount();
})();
