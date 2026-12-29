(() => {
    'use strict';
    const scopes = [1];
    const encoded = value => encodeURIComponent(String(value || '')).replace(/'/g, '%27');
    window.rankChartRowAttributes = (stock, efriend = false) => {
        const code = String(efriend ? stock.pdno || '' : stock.stk_cd || '').replace(/_(AL|NX)$/i, '');
        if (!/^[0-9A-Za-z]{6}$/.test(code)) return '';
        const name = efriend ? stock.prdt_name : stock.stk_nm || stock.isu_nm;
        const market = ['K', 'Q'].includes(stock.mkt_type) ? stock.mkt_type : '';
        return `data-chart-code="${code}" data-chart-name="${encoded(name || code)}" data-chart-market="${market}" tabindex="0" role="button" aria-label="${encoded(name || code)}"`;
    };

    document.addEventListener('DOMContentLoaded', () => {
        if(window.rankIndependentClient){initialize();return;}
        const panel=document.getElementById('concentrationChartPanel');
        if(!panel)return;
        for(const element of [panel,...panel.querySelectorAll('*')])for(const attr of ['id','aria-controls','aria-describedby']){const value=element.getAttribute(attr);if(value)element.setAttribute(attr,value.replaceAll('concentration','combinedConcentration'));}
        panel.querySelector('h2').textContent='쏠림율';panel.setAttribute('aria-label','쏠림율 차트');
        panel.querySelector('#combinedConcentrationMore').setAttribute('data-action','more');panel.querySelector('#combinedConcentrationPeriod').classList.add('concentration-period');
        initialize('combined');
        window.getCombinedRankChartState=window.getRankChartState;
    });
    function initialize(broker = '') {
        // 화면에 만드는 카드는 독립창 기본 카드(broker '')와 메인 통합 카드('combined') 둘뿐이다(증권사별 비교 카드는 2026-11-22 정리).
        const combined = broker === 'combined', prefix = 'combinedConcentration';
        const state = { selection: null, mode: 'day', interval: 1, points: [], cursor: null,
            hasMore: false, busy: false, visible: 0, start: 0, request: 0, controller: null, hover: null, drag: null };
        const chartKey = broker ? prefix : 'concentration';
        const get = id => document.getElementById(broker ? id.replace(/^concentration/, prefix) : id);
        const api = name => name;
        let refreshPending = false, refreshTimer = null;
        // A new stock or 일/분 load clears state.points (prices load into it separately), but the canvases keep the
        // previous graphs under the loading blur until the answer arrives, as the automatic refresh does (2026-11-13).
        let heldView = false;
        function flushRefresh() {
            if (!refreshPending || state.busy || state.drag || (typeof isCapturing !== 'undefined' && isCapturing) || refreshTimer) return;
            refreshTimer = setTimeout(() => { refreshTimer = null; if (refreshPending) window[api('refreshConcentrationChart')]?.(); }, 0);
        }
        const panel = get('concentrationChartPanel');
        if (!panel) return;
        if (!window.rankIndependentClient) panel.querySelector('h2').textContent = combined ? '쏠림율' : '쏠림율(키움)';
        window.RankSupplyGuide?.attach(panel, 'concentration', window.rankIndependentClient ? 'combined' : broker || 'kiwoom');
        document.addEventListener('click', event => {
            if (window.rankCandleSyncing) return;
            const selector = window.rankIndependentClient
                ? '#concentrationChartPanel .concentration-candle-toggle, #rankSupplyChartPanel .concentration-candle-toggle'
                : '.rank-chart-row .concentration-candle-toggle';
            const button = event.target.closest?.(selector);
            if (!button || button.disabled) return;
            const open = button.getAttribute('aria-expanded') !== 'true';
            if (!window.rankIndependentClient) window.rankMainCandleOpen=open;
            event.preventDefault(); event.stopImmediatePropagation();
            window.rankCandleSyncing = true;
            if (window.rankIndependentClient) window.rankIndependentCandleHeights = new Map(
                [...document.querySelectorAll(selector)].map(target => {
                    const chart = target.closest('.panel');
                    return [chart.id, chart.querySelector('.concentration-chart-area, .rank-adr-area').clientHeight];
                }));
            try {
                // Reuse each chart's own loading, rendering and accessibility logic.
                for (const target of document.querySelectorAll(selector)) {
                    if (!target.disabled && (target.getAttribute('aria-expanded') === 'true') !== open) target.click();
                }
            } finally { window.rankCandleSyncing = false; window.rankIndependentCandleHeights = null; }
            if (typeof saveAppData === 'function') saveAppData();
        }, true);
        const canvas = get('concentrationCanvas');
        const status = get('concentrationStatus');
        const name = get('concentrationStockName');
        const market = get('concentrationMarket');
        const more = get('concentrationMore');
        const slider = get('concentrationRange');
        const zoomIn = get('concentrationZoomIn');
        const zoomOut = get('concentrationZoomOut');
        const tooltip = get('concentrationTooltip');
        const currentRate = get('concentrationCurrentRate');
        const valueWithDate = document.createElement('span'); valueWithDate.className = 'chart-value-with-date';
        currentRate.before(valueWithDate); valueWithDate.append(currentRate);
        const currentCumulative=document.createElement('span');currentCumulative.className='concentration-current-cumulative';currentCumulative.hidden=true;valueWithDate.append(currentCumulative);
        const currentDate = document.createElement('span'); currentDate.className = 'chart-value-date concentration-value-date'; currentDate.textContent = '—';
        panel.append(currentDate);
        function positionCurrentDate() {
            const box = panel.getBoundingClientRect(), row=currentRate.closest('.concentration-timeframe-row');
            if(row)valueWithDate.style.top=`${row.getBoundingClientRect().top-box.top-panel.clientTop}px`;
            const value = currentRate.getBoundingClientRect();
            currentDate.style.right = `${box.right - panel.clientLeft - value.right}px`;
            currentDate.style.top = `${value.top - box.top - panel.clientTop - 15}px`;
        }
        currentRate.closest('.concentration-timeframe-row')?.addEventListener('scroll', positionCurrentDate);
        const chartArea = canvas.parentElement;
        tooltip.className = 'chart-hover-info';
        chartArea.before(tooltip);
        const ctx = canvas.getContext('2d');
        const candleCanvas = get('concentrationCandleCanvas');
        const candleArea = get('concentrationCandleArea');
        const candleTooltip = get('concentrationCandleTooltip');
        const candleToggle = get('concentrationCandleToggle');
        const candleCtx = candleCanvas.getContext('2d');
        let geometry = null;
        let sharedRevision = 0;
        let candleGeometry = null;
        let candlePointerY = null;
        const selectionKey=chartKey+'SelectedStockV1';
        function validSelection(stock){return stock && typeof stock.code==='string' && /^[0-9A-Za-z]{6}$/.test(stock.code) && typeof stock.name==='string' && stock.name.trim();}
        function rememberSelection(){try{if(validSelection(state.selection))localStorage.setItem(selectionKey,JSON.stringify(state.selection));}catch{}}
        function restoreSelection(){
            if(state.selection)return false;
            let stock;
            try{stock=JSON.parse(localStorage.getItem(selectionKey)||'null');}catch{}
            if(!validSelection(stock))return false;
            state.selection={code:stock.code,name:stock.name};name.value=stock.name;
            rememberSelection();selectedRows();return true;
        }

        window[api('getConcentrationDisplaySettings')] = () => ({
            marketPins: window.getRankMarketPins?.() || [],
            chartGuideEdits: window.RankSupplyGuide?.getEdits() || {},
            candleOpen: !candleArea.hidden, mode: state.mode, interval: state.interval,
            selection:state.selection && {...state.selection},
            ...(window.getRankCombinedTurnoverCandleOpen ? { combinedTurnoverCandleOpen: window.getRankCombinedTurnoverCandleOpen() } : {}),
            ...(window.getRankTurnoverCandleOpen ? { turnoverCandleOpen: window.getRankTurnoverCandleOpen() } : {}),
            ...(window.getRankVolatilityDisplaySettings ? { volatility: window.getRankVolatilityDisplaySettings() } : {}),
            ...(window.getRankBreadthDisplaySettings ? { breadth: window.getRankBreadthDisplaySettings() } : {}),
            ...(window.getRankTestMarketSupplyDisplaySettings ? { testMarketSupply: window.getRankTestMarketSupplyDisplaySettings() } : {}),
            ...(window.getRankTestMarketSupplySecondaryDisplaySettings ? { testMarketSupplySecondary: window.getRankTestMarketSupplySecondaryDisplaySettings() } : {}),
            ...(window.getRankCombinedSupplyDisplaySettings ? { combinedSupply: window.getRankCombinedSupplyDisplaySettings() } : {}),
            ...(window.getRankSentimentDisplaySettings ? { sentiment: window.getRankSentimentDisplaySettings() } : {})
        });
        window[api('applyConcentrationDisplaySettings')] = settings => {
            if(combined && settings?.combinedConcentration)settings={...settings,...settings.combinedConcentration};
            if(settings && Object.hasOwn(settings,'marketPins'))window.applyRankMarketPins?.(settings.marketPins);
            if (settings && Object.hasOwn(settings, 'chartGuideEdits')) window.RankSupplyGuide?.applyEdits(settings.chartGuideEdits);
            const nextCandleOpen = settings?.candleOpen === true;
            if(!window.rankIndependentClient)window.rankMainCandleOpen=nextCandleOpen;
            if (nextCandleOpen !== !candleArea.hidden) document.dispatchEvent(new CustomEvent('rank-candle-display', { detail: { open: nextCandleOpen } }));
            const mode = settings?.mode === 'minute' ? 'minute' : 'day';
            const interval = scopes.includes(Number(settings?.interval)) ? Number(settings.interval) : 1;
            const selectionChanged=validSelection(settings?.selection) && state.selection?.code!==settings.selection.code;
            if(validSelection(settings?.selection)){state.selection={code:settings.selection.code,name:settings.selection.name};name.value=state.selection.name;rememberSelection();}
            const restored=restoreSelection();
            const changed = state.mode !== mode || state.interval !== interval || selectionChanged || restored;
            state.mode = mode; state.interval = interval;
            candleArea.hidden = settings?.candleOpen !== true;
            candleToggle.setAttribute('aria-expanded', String(!candleArea.hidden));
            candleToggle.textContent = '캔들차트';
            candleToggle.setAttribute('aria-label', candleArea.hidden ? '캔들차트 펼치기' : '캔들차트 접기');
            {
                if (!window.rankIndependentClient || settings && 'turnoverCandleOpen' in settings) window.applyRankTurnoverCandleOpen?.(window.rankIndependentClient ? settings.turnoverCandleOpen === true : nextCandleOpen);
                if (settings && 'volatility' in settings) window.applyRankVolatilityDisplaySettings?.(window.rankIndependentClient ? settings.volatility : {...settings.volatility,candleOpen:nextCandleOpen});
                if (settings && 'breadth' in settings) window.applyRankBreadthDisplaySettings?.(window.rankIndependentClient ? settings.breadth : {...settings.breadth,candleOpen:nextCandleOpen});
                if (settings && 'testMarketSupply' in settings) window.applyRankTestMarketSupplyDisplaySettings?.(settings.testMarketSupply);
                if (settings && 'testMarketSupplySecondary' in settings) window.applyRankTestMarketSupplySecondaryDisplaySettings?.(settings.testMarketSupplySecondary);
                if (settings && 'combinedSupply' in settings) window.applyRankCombinedSupplySettings?.(settings.combinedSupply);
                if (settings && 'sentiment' in settings) window.applyRankSentimentDisplaySettings?.(window.rankIndependentClient ? settings.sentiment : {...settings.sentiment,candleOpen:nextCandleOpen});
                if(!window.rankIndependentClient){ window.applyRankTestMarketSupplyCandleOpen?.(nextCandleOpen); window.applyRankTestMarketSupplySecondaryCandleOpen?.(nextCandleOpen); window.applyRankSupplyCandleOpen?.(nextCandleOpen); window.applyRankKisSupplyCandleOpen?.(nextCandleOpen); window.applyRankCombinedSupplyCandleOpen?.(nextCandleOpen); window.applyRankFuturesSupplyCandleOpen?.(nextCandleOpen); window.applyRankLsSupplyCandleOpen?.(nextCandleOpen); window.applyRankMarketSupplyCandleOpen?.(nextCandleOpen); }
                window.applyRankCombinedTurnoverCandleOpen?.(settings?.combinedTurnoverCandleOpen ?? nextCandleOpen);
                if(!window.rankIndependentClient)window.applyRankStrengthCandleOpen?.(nextCandleOpen);
                // 서버 화면 설정의 선택 종목을 체결강도 카드에도 알려 준다(2026-12-08).
                if(combined && !window.rankIndependentClient && validSelection(settings?.selection))window.applyRankStrengthSelection?.(settings.selection);
                window.applyKisConcentrationDisplaySettings?.(settings); window.applyLsConcentrationDisplaySettings?.(settings);
            }
            state.hover = null; tooltip.hidden = true; candleTooltip.hidden = true;
            draw();
            if(!changed && state.selection && !candleArea.hidden)void loadIndependentPrices(false);
            if (changed && state.selection) load();
        };
        function saveDisplaySettings() {
            if (!window.rankCandleSyncing && typeof saveAppData === 'function') saveAppData();
        }
        function updateControls() {
            window.RankChartAxis.loadingBar(chartArea,state.busy,'쏠림율');
            window.RankChartAxis.loadingBar(candleCanvas.parentElement,priceBusy,'캔들');
            canvas.classList.toggle('is-loading', state.busy);
            candleCanvas.classList.toggle('is-loading', priceBusy);
            if (state.busy || state.hover == null) candleTooltip.hidden = true;
            chartArea.setAttribute('aria-busy', String(state.busy));
            panel.querySelectorAll('[data-chart-mode]').forEach(button => {
                const active = button.dataset.chartMode === state.mode;
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
            panel.querySelectorAll('[data-chart-interval]').forEach(button => {
                const active = Number(button.dataset.chartInterval) === state.interval;
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
                button.disabled = state.mode === 'day';
            });
            more.disabled = !state.selection || state.busy || !(state.hasMore || hasPriceHistory());
            more.setAttribute('aria-busy', String(state.busy));
            zoomIn.disabled = state.busy || state.points.length < 2 || state.visible <= Math.min(10, state.points.length);
            zoomOut.disabled = state.busy || !state.points.length || state.visible >= state.points.length;
            slider.max = String(Math.max(0, state.points.length - state.visible));
            slider.value = String(state.start);
            slider.disabled = state.busy || !state.points.length || state.visible >= state.points.length;
            window.RankChartAxis.updateSlider(chartKey,slider,state.busy);
        }
        function selectedRows() {
            document.querySelectorAll('#tab_rank tr[data-chart-code]').forEach(row => {
                const selected = row.dataset.chartCode === state.selection?.code;
                row.classList.toggle('concentration-selected', selected);
                row.setAttribute('aria-pressed', String(selected));
                row.setAttribute('aria-label', `${decodeURIComponent(row.dataset.chartName)} 쏠림율 차트 보기`);
            });
        }
        function formatDate(time) { return `${time.slice(4, 6)}/${time.slice(6, 8)}`; }
        function formatTime(time) { return `${time.slice(8, 10)}:${time.slice(10, 12)}`; }
        function validCandle(point) {
            return [point.stock_open, point.stock_high, point.stock_low, point.stock_price].every(value => Number.isFinite(value) && value > 0)
                && point.stock_high >= Math.max(point.stock_open, point.stock_price)
                && point.stock_low <= Math.min(point.stock_open, point.stock_price);
        }
        // 'YYYYMMDDHHMMSS'(한국 시각) → ms. 일봉 이평의 거래일 · 시가 판단용.
        // 같은 글자 시각은 한 번만 바꾼다(2026-11-24): 조회가 올 때마다 봉 객체가 새로 만들어져도 글자는 같다.
        const candleTimes = new Map();
        function candleTime(point) {
            const s = String(point.time || '');
            let t = candleTimes.get(s);
            if (t === undefined) {
                t = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10) - 9, +s.slice(10, 12), +s.slice(12, 14) || 0);
                if (candleTimes.size > 100000) candleTimes.clear();
                candleTimes.set(s, t);
            }
            return t;
        }
        function candleChange(point) {
            return Number.isFinite(point.stock_change_rate) ? point.stock_change_rate : null;
        }
        function drawHoverValue(context, plot, y, value, label, color = '#000', showLine = true) {
            const py=y(value), badgeY=Math.max(plot.top+10,Math.min(plot.bottom-10,py));
            context.save();context.lineWidth=1;context.strokeStyle=color;context.setLineDash([3,3]);
            if(showLine){context.beginPath();context.moveTo(plot.left,py);context.lineTo(plot.right,py);context.stroke();}context.setLineDash([]);
            context.font='bold 11px Arial';context.fillStyle=color;
            const badgeWidth=context.measureText(label).width+12,badgeX=Math.max(0,context.canvas.clientWidth-badgeWidth-4);
            context.fillRect(badgeX,badgeY-10,badgeWidth,20);
            context.fillStyle='#fff';context.textAlign='left';context.textBaseline='middle';context.fillText(label,badgeX+6,badgeY);context.restore();
        }
        function drawCandles(points, plot, x, ratio, labels, boundaries) {
            candleGeometry = null;
            if (candleArea.hidden) return;
            const width = chartArea.clientWidth, height = candleArea.clientHeight;
            candleCanvas.width = Math.round(width * ratio); candleCanvas.height = Math.round(height * ratio);
            candleCtx.setTransform(ratio, 0, 0, ratio, 0, 0); candleCtx.clearRect(0, 0, width, height);

            // 그래프 영역(plot.left~right) 밖 봉은 빼고 그린다(2026-11-21: 과거 분봉 구간 보기에서 구간 밖 오늘 봉이 오른쪽 가격축 위에 그려졌다).
            // 봉 위치는 한 번만 계산해 둔다(2026-11-23: 가격축 계산이 봉마다 points.indexOf로 위치를 찾아, 1만 5천 봉에서 그리기 한 번에 수십 ms씩 걸렸다).
            const xs = [], shown = [];
            points.forEach((p, i) => { if (!validCandle(p)) return; const px = x(i); if (Number.isFinite(px) && px >= plot.left - 0.5 && px <= plot.right + 0.5) { shown.push(i); xs.push(px); } });
            const candles = shown.map(i => points[i]);
            if (!candles.length) {
                candleCtx.font='12px Inter, sans-serif';candleCtx.textAlign='center';candleCtx.fillStyle='#64748b';labels.forEach(({label,labelX})=>candleCtx.fillText(label,labelX,height-14));
                candleCtx.fillStyle = '#64748b'; candleCtx.font = '12px Inter, sans-serif'; candleCtx.textAlign = 'center';
                candleCtx.fillText('캔들 데이터가 없습니다.', width / 2, height / 2); return;
            }
            const layout=window.RankChartAxis.candleLayout(candles,p=>p.stock_low,p=>p.stock_high,(p,i)=>xs[i],height,plot.left,plot.right);
            const {top,bottom,minimum,maximum,y}=layout,candleWidth=layout.width;
            candleGeometry = { plot: { ...plot, top, bottom }, points, x, y, candleWidth, width, height };
            candleCtx.font = '12px Inter, sans-serif'; candleCtx.textBaseline = 'middle';
            for (let tick = 0; tick <= 4; tick++) {
                const price = minimum + (maximum - minimum) * tick / 4;
                candleCtx.beginPath(); candleCtx.setLineDash([3,5]); candleCtx.strokeStyle = '#b8c1cc';
                candleCtx.moveTo(plot.left, y(price)); candleCtx.lineTo(plot.right, y(price)); candleCtx.stroke();
                candleCtx.fillStyle = '#64748b'; candleCtx.textAlign = 'right';
                candleCtx.fillText(Math.round(price).toLocaleString('ko-KR'), width - 4, y(price));
            }
            candleCtx.setLineDash([]);
            if(state.mode==='minute')window.RankChartAxis.drawDayBoundaries(candleCtx,plot.left,plot.right,top,bottom);
            boundaries.forEach(boundaryX => {
                candleCtx.beginPath(); candleCtx.setLineDash([3, 5]); candleCtx.strokeStyle = '#b8c1cc';
                candleCtx.moveTo(boundaryX, top); candleCtx.lineTo(boundaryX, bottom); candleCtx.stroke();
            });
            candleCtx.setLineDash([]);
            const bodyWidth = candleWidth;
            candleCtx.save(); candleCtx.beginPath(); candleCtx.rect(plot.left - bodyWidth, top - 1, plot.right - plot.left + bodyWidth * 2, bottom - top + 2); candleCtx.clip();
            // 같은 색 봉은 꼬리를 한 경로로 모아 한 번에 긋는다(봉마다 stroke 하던 것을 색마다 한 번으로).
            candleCtx.lineWidth = 1;
            for (const [color, up] of [['#e11d48', true], ['#2563eb', false]]) {
                candleCtx.strokeStyle = color; candleCtx.fillStyle = color; candleCtx.beginPath();
                candles.forEach((point, k) => { if ((point.stock_price >= point.stock_open) !== up) return; candleCtx.moveTo(xs[k], y(point.stock_high)); candleCtx.lineTo(xs[k], y(point.stock_low)); });
                candleCtx.stroke();
                candles.forEach((point, k) => {
                    if ((point.stock_price >= point.stock_open) !== up) return;
                    const open = y(point.stock_open), close = y(point.stock_price);
                    candleCtx.fillRect(xs[k] - bodyWidth / 2, Math.min(open, close), bodyWidth, Math.max(1, Math.abs(open - close)));
                });
            }
            candleCtx.restore();
            // 분봉에만 일봉 기준 이평(2026-11-24, docs/MINUTE_DAILY_MA.md): 선택 종목 통합 일봉.
            if (state.mode === 'minute' && state.selection?.code) window.RankDayMa?.draw(candleCtx, { target: `stock:${state.selection.code}`, candles: points.filter(validCandle), visible: candles,
                time: candleTime, open: p => p.stock_open, x: (p, k) => xs[k], y, left: plot.left, right: plot.right, top, bottom, redraw: draw });
            if (state.hover != null && points[state.hover]) {
                candleCtx.beginPath(); candleCtx.setLineDash([3,3]); candleCtx.strokeStyle = '#000';
                candleCtx.moveTo(x(state.hover), top); candleCtx.lineTo(x(state.hover), bottom); candleCtx.stroke(); candleCtx.setLineDash([]);
                const point=points[state.hover];
                const price = point.stock_price;
                if(validCandle(point))drawHoverValue(candleCtx,{...plot,top,bottom},y,price,Math.round(price).toLocaleString('ko-KR'));
            }
            if (state.drag) {
                const left = Math.min(state.drag.startX, state.drag.endX);
                const span = Math.abs(state.drag.endX - state.drag.startX);
                candleCtx.fillStyle = state.drag.endX >= state.drag.startX ? 'rgba(15, 23, 42, 0.12)' : 'rgba(234, 88, 12, 0.12)';
                candleCtx.fillRect(left, top, span, bottom - top);
            }
            candleCtx.textAlign = 'center'; candleCtx.fillStyle = '#64748b';
            labels.forEach(({ label, labelX }) => candleCtx.fillText(label, labelX, height - 14));
        }
        candleToggle.addEventListener('click', () => {
            const settings = window[api('getConcentrationDisplaySettings')]();
            settings.candleOpen = !settings.candleOpen;
            window[api('applyConcentrationDisplaySettings')](settings);
            saveDisplaySettings();
        });
        function draw() {
            if(window.rankIndependentClient)panel.querySelector('h2').textContent='쏠림율';
            window.RankChartAxis.candleLabel(candleArea,state.selection?.name || state.selection?.code || '');
            if (!window.rankIndependentClient) document.dispatchEvent(new Event('rank-chart-state'));
            if (heldView && state.busy) { updateControls(); return; }
            const width = chartArea.clientWidth;
            if (!width) return;
            const height = chartArea.clientHeight;
            const ratio = window.devicePixelRatio || 1;
            const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
            if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
            if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            ctx.clearRect(0, 0, width, height);
            ctx.lineWidth = 1;
            const plot = { left: 16, top: 10, right: width - 58, bottom: height - 34 };
            {const view=window.RankChartAxis.sharedRange(chartKey,state.points,p=>p.time,state.mode,state.start,state.visible,draw);state.start=view.start;state.visible=view.count ?? state.visible;}
            const points = state.points.slice(state.start, state.start + state.visible);
            const cumulative=state.mode==='minute'?window.RankChartAxis.concentrationCumulative(state.points):new Map();
            // A share of market turnover is always shown on a fixed 0~100% axis (10% ticks).
            const tickStep = 10, axisMaximum = 100;
            const tickCount = Math.round(axisMaximum / tickStep);
            ctx.font = '12px Inter, sans-serif';
            const maxPrice = points.reduce((max, point) => Math.max(max, point.stock_high || 0), 0);
            const priceMargin = !candleArea.hidden ? ctx.measureText(Math.ceil(maxPrice * 1.1).toLocaleString()).width + 18 : 0;
            plot.right = width - Math.max(58, priceMargin, ctx.measureText(`${axisMaximum.toLocaleString()}%`).width + 18);
            Object.assign(plot,window.RankChartAxis.plotBounds(chartKey,width,plot.left,plot.right));
            const xLabels = [];
            const boundaries = [];
            canvas.setAttribute('aria-label', `시장 거래대금 대비 종목 거래대금 비율 차트, 세로축 0~100% 고정`);
            const sessionX=window.RankChartAxis.sessionX(points,p=>p.time,plot.left,plot.right,state.mode==='minute',state.mode==='day');
            const x = index => sessionX?sessionX(points[index].time):points.length <= 1 ? (plot.left + plot.right) / 2
                : plot.left + index / (points.length - 1) * (plot.right - plot.left);
            // A value above the 100% top (a data glitch) is drawn at the top edge rather than outside the plot.
            const y = value => plot.bottom - Math.min(value, axisMaximum) / axisMaximum * (plot.bottom - plot.top);
            geometry = { plot, points, x, y, width, height };
            ctx.font = '12px Inter, sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#64748b';
            // 60% is a reference level: always labelled and drawn as a solid line (the other ticks stay dotted).
            const reference = 60, ticks = [...new Set([...Array.from({ length: tickCount + 1 }, (_, tick) => tick * tickStep), reference])].sort((a, b) => a - b);
            for (const percent of ticks) {
                ctx.beginPath(); ctx.setLineDash(percent === reference ? [] : [3, 5]); ctx.strokeStyle = percent === reference ? '#64748b' : '#b8c1cc'; ctx.lineWidth = 1;
                ctx.moveTo(plot.left, y(percent)); ctx.lineTo(plot.right, y(percent)); ctx.stroke();
                ctx.textAlign = 'right'; ctx.fillText(`${percent.toLocaleString()}%`, width - 4, y(percent));
            }
            // Minute separators use the same 08:00 clock boundary on every card.
            if(state.mode==='minute')window.RankChartAxis.drawDayBoundaries(ctx,plot.left,plot.right,plot.top,plot.bottom);
            else {
                const boundaryLength = state.mode === 'minute' ? 8 : 6;
                let lastDay = points[0]?.time.slice(0, boundaryLength);
                let lastBoundaryX = -Infinity;
                for (let i = 1; i < points.length; i++) {
                    const day = points[i].time.slice(0, boundaryLength);
                    if (day !== lastDay) {
                        if (x(i) - lastBoundaryX >= 32) {
                            ctx.beginPath(); ctx.setLineDash([3, 5]); ctx.strokeStyle = '#b8c1cc';
                            ctx.moveTo(x(i), plot.top); ctx.lineTo(x(i), plot.bottom); ctx.stroke();
                            lastBoundaryX = x(i);
                            boundaries.push(lastBoundaryX);
                        }
                        lastDay = day;
                    }
                }
            }
            ctx.setLineDash([]);
            if (!points.length) {
                if(state.mode==='minute'){xLabels.push(...window.RankChartAxis.ticks(ctx,points,p=>p.time,(_,i)=>x(i),plot.left,plot.right,state.mode));ctx.textAlign='center';ctx.fillStyle='#64748b';xLabels.forEach(({label,labelX})=>ctx.fillText(label,labelX,height-14));}
                ctx.textAlign = 'center'; ctx.fillStyle = '#64748b';
                if (!state.busy) ctx.fillText(state.selection
                    ? '표시할 데이터가 없습니다.' : '위 테이블에서 종목을 선택하세요.', width / 2, height / 2);
            } else {
                ctx.save(); ctx.beginPath(); ctx.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top); ctx.clip();
                ctx.lineWidth = 2; ctx.strokeStyle = '#339af0'; ctx.setLineDash([]); ctx.beginPath();
                let connected = false;
                points.forEach((point, i) => {
                    if (point.value == null) { connected = false; return; }
                    if (connected) ctx.lineTo(x(i), y(point.value)); else ctx.moveTo(x(i), y(point.value));
                    connected = true;
                });
                ctx.stroke();
                if(state.mode==='minute'){
                    ctx.beginPath();ctx.strokeStyle='#ea580c';ctx.lineWidth=2;let previousDay=null,connected=false;
                    points.forEach((p,i)=>{const value=cumulative.get(p.time),day=p.time.slice(0,8);
                        if(!Number.isFinite(value)){connected=false;return;}
                        if(!connected||previousDay!==day)ctx.moveTo(x(i),y(value));else ctx.lineTo(x(i),y(value));
                        connected=true;previousDay=day;
                    });ctx.stroke();
                    if(state.hover!=null && Number.isFinite(cumulative.get(points[state.hover]?.time))){const value=cumulative.get(points[state.hover].time);ctx.fillStyle='#ea580c';ctx.beginPath();ctx.arc(x(state.hover),y(value),4,0,Math.PI*2);ctx.fill();}
                }
                ctx.restore();
                const latest = points.at(-1);
                if (Number.isFinite(latest?.value) && latest.time === state.points.at(-1)?.time) {
                    const lastX = x(points.length - 1);
                    const lastY = y(latest.value);
                    ctx.beginPath(); ctx.fillStyle = '#f97316'; ctx.arc(lastX, lastY, 4, 0, 2 * Math.PI); ctx.fill();
                }
                ctx.fillStyle = '#64748b'; ctx.textAlign = 'center';
                xLabels.push(...window.RankChartAxis.eightTick(ctx,window.RankChartAxis.ticks(ctx, points, p=>p.time, (_,i)=>x(i), plot.left, plot.right, state.mode),plot.left,plot.right,state.mode==='minute',window.RankChartAxis.sessionStartLabel(points,p=>p.time)));
                xLabels.forEach(({label,labelX})=>ctx.fillText(label,labelX,height-14));
                if (state.hover != null && points[state.hover]) {
                    ctx.beginPath(); ctx.setLineDash([3, 3]); ctx.strokeStyle = '#000';
                    ctx.moveTo(x(state.hover), plot.top); ctx.lineTo(x(state.hover), plot.bottom); ctx.stroke(); ctx.setLineDash([]);
                    const point = points[state.hover];
                    if (Number.isFinite(point.value)) {
                        drawHoverValue(ctx,plot,y,point.value,`${point.value.toFixed(1)}%`);
                        ctx.fillStyle = '#000';
                        ctx.beginPath(); ctx.arc(x(state.hover), y(point.value), 4, 0, Math.PI * 2); ctx.fill();
                    }
                }
            }
            if (state.drag) {
                const left = Math.min(state.drag.startX, state.drag.endX);
                const span = Math.abs(state.drag.endX - state.drag.startX);
                ctx.fillStyle = state.drag.endX >= state.drag.startX ? 'rgba(15, 23, 42, 0.12)' : 'rgba(234, 88, 12, 0.12)';
                ctx.fillRect(left, plot.top, span, plot.bottom - plot.top);
            }
            drawCandles(points, plot, x, ratio, xLabels, boundaries);
            const lastCumulativePoint=points.findLast(p=>Number.isFinite(cumulative.get(p.time)));
            if(state.mode==='minute' && lastCumulativePoint){
                const value=cumulative.get(lastCumulativePoint.time);
                drawHoverValue(ctx,plot,y,value,`${value.toFixed(1)}%`,'#ea580c',false);
            }
            const current = state.points.findLast(point=>Number.isFinite(point.value));
            currentCumulative.hidden=state.mode!=='minute';
            const cumulativeAtCurrent=cumulative.get(current?.time);
            currentCumulative.textContent=`누적 ${Number.isFinite(cumulativeAtCurrent)?cumulativeAtCurrent.toFixed(1)+'%':'—'}`;
            currentCumulative.title=current?`${current.time.slice(0,8)} ${formatTime(current.time)} 기준 당일 누적 쏠림율`:'당일 누적 자료 없음';

            currentRate.textContent = Number.isFinite(current?.value)
                ? `${current.value.toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : '-';
            currentDate.textContent = Number.isFinite(current?.value) && /^\d{8}/.test(current.time)
                ? `${current.time.slice(0,4)}-${current.time.slice(4,6)}-${current.time.slice(6,8)}` : '—';
            const hovered=points[state.hover];
            if(state.hover!=null && hovered){
                const change=candleChange(hovered),date=`${hovered.time.slice(0,4)}-${hovered.time.slice(4,6)}-${hovered.time.slice(6,8)}`;
                const sum=cumulative.get(hovered.time);
                tooltip.textContent=`${date}${state.mode==='minute'?' '+formatTime(hovered.time):''} · 쏠림율 ${Number.isFinite(hovered.value)?hovered.value.toFixed(1)+'%':'—'}${state.mode==='minute'?' · 당일 누적 '+(Number.isFinite(sum)?sum.toFixed(1)+'%':'미제공'):''} · 상승률 ${Number.isFinite(change)?change.toFixed(1)+'%':'—'}`;
                tooltip.hidden=false;
            }else tooltip.hidden=true;
            positionCurrentDate();
            const first = points[0], last = points.at(-1);
            const periodDate = time => `${time.slice(0,4)}-${time.slice(4,6)}-${time.slice(6,8)}`;
            get('concentrationPeriod').textContent = first
                ? `${periodDate(first.time)}${state.mode === 'minute' ? ` ${formatTime(first.time)}` : ''} — ${periodDate(last.time)}${state.mode === 'minute' ? ` ${formatTime(last.time)}` : ''} · ${points.length.toLocaleString()} / ${state.points.length.toLocaleString()}봉`
                : '쏠림율';
            updateControls();
        }
        let todayOnly = true;
        // 과거 분봉 구간 보기(2026-11-21, RankChartAxis.showWindow): windowBase(YYYYMMDD)가 있으면 첫 쪽을 오늘이 아니라 그날 끝부터 받는다(서버 base_dt).
        // 그 뒤 더 불러오기 · 구간 채우기는 그 세션 커서로 거슬러 간다.
        let windowBase = '';
        async function seekWindow(day) {
            if (!state.selection || state.mode !== 'minute') return;
            windowBase = day; priceIdentity = ''; priceCursor = null;
            await load(false, false); todayOnly = false;
            if (!candleArea.hidden) await loadIndependentPrices(false);
        }
        // 일봉에 가 있는 동안 구간 보기가 끝나도(당일 · 오늘 포함 확대로 다시 분봉) 옛 구간 기준일을 지운다(2026-11-24). 예전엔 분봉일 때만
        // 불러 windowBase가 남아, 과거 구간을 본 뒤 일봉에서 다시 분봉으로 오면 쏠림율만 옛 구간을 받았다. 다시 받기는 분봉일 때만 한다.
        function leaveWindow() { if (!windowBase) return; windowBase = ''; priceIdentity = ''; priceCursor = null; if (state.mode === 'minute') void load(false, false); }
        let priceController,priceIdentity='',priceCursor=null,priceBusy=false,priceWork;
        function hasPriceHistory(){return !candleArea.hidden && priceIdentity===`${state.selection?.code}:${state.mode}:${state.interval}` && !!priceCursor;}
        function loadIndependentPrices(append){
            const identity=`${state.selection?.code}:${state.mode}:${state.interval}`;
            if(priceBusy && identity===priceIdentity)return append?priceWork.then(()=>identity===`${state.selection?.code}:${state.mode}:${state.interval}`?loadIndependentPrices(true):undefined):priceWork;
            return priceWork=performPriceLoad(append);
        }
        async function performPriceLoad(append){
            if(!state.selection || candleArea.hidden)return;
            const identity=`${state.selection.code}:${state.mode}:${state.interval}`;
            if(priceBusy && identity===priceIdentity && !append)return;
            if(identity!==priceIdentity){priceIdentity=identity;priceCursor=null;}
            if(append && !priceCursor)return;
            priceController?.abort();const current=priceController=new AbortController();priceBusy=true;
            try{
                const response=await (window.RankChartCache?.fetch || fetch)('/api/concentration-chart',{
                    method:'POST',headers:{'Content-Type':'application/json'},signal:current.signal,
                    body:JSON.stringify({code:state.selection.code,mode:state.mode,interval:state.interval,prices_only:true,cursor:append?priceCursor:null,...(!append&&windowBase&&state.mode==='minute'?{base_dt:windowBase}:{})})
                });
                const result=await response.json();
                if(current!==priceController || identity!==`${state.selection?.code}:${state.mode}:${state.interval}`)return;
                if(!response.ok || !result.success)throw new Error(result.error || '캔들 조회 실패');
                // 자동 갱신(append 아님)은 첫 쪽만 다시 받는다. 이미 더 과거 가격까지 받아 두었으면 다음 쪽 커서를 되돌리지 않는다
                // (2026-11-23 오라클 측정: 갱신 뒤 더 불러오기가 이미 받은 9/3부터 가격을 다시 받았다. 쏠림율 본 조회와 같은 원인).
                const firstFresh=result.points?.[0]?.time,olderPrice=!append && firstFresh && state.points.some(p=>Number.isFinite(p.stock_price) && p.time<firstFresh);
                if(!olderPrice)priceCursor=result.has_more?result.cursor:null;
                const merged=new Map(state.points.map(p=>[p.time,p]));
                for(const p of result.points || []){
                    const old=merged.get(p.time);
                    merged.set(p.time,old?{...p,...old,...Object.fromEntries(['stock_open','stock_high','stock_low','stock_price'].filter(f=>Number.isFinite(p[f])).map(f=>[f,p[f]]))}:p);
                }
                const oldLength=state.points.length,visible=state.visible,anchor=state.points[state.start]?.time;
                const following=state.start+visible>=oldLength;
                state.points=[...merged.values()].sort((a,b)=>a.time.localeCompare(b.time));
                state.visible=visible && visible<oldLength?Math.min(visible,state.points.length):state.points.length;
                state.start=following?Math.max(0,state.points.length-state.visible):Math.max(0,state.points.findIndex(p=>p.time>=anchor));
                // Candles of the new stock arrived first: show them now instead of the held previous graph.
                if(state.points.length)heldView=false;
            }catch(error){if(error.name!=='AbortError' && current===priceController)candleTooltip.title=error.message;}
            finally{if(current===priceController){priceBusy=false;sharedRevision++;updateControls();draw();}}
        }
        async function ensurePriceRange(target){
            const identity=`${state.selection?.code}:${state.mode}:${state.interval}`;
            if(candleArea.hidden)return;
            await priceWork;
            for(let page=0;page<80&&identity===`${state.selection?.code}:${state.mode}:${state.interval}`;page++){
                const first=state.points.filter(p=>Number.isFinite(p.stock_price)).map(p=>p.time.slice(0,8)).sort()[0];
                if(first && first<=String(target).replace(/\D/g,'').slice(0,8) || !priceCursor)return;
                const before=priceCursor;await loadIndependentPrices(true);
                if(before===priceCursor)throw new Error('캔들 과거 조회가 진행되지 않았습니다.');
            }
        }
        window.RankChartAxis.todayButton(panel,'[data-chart-mode="minute"]',()=>state.mode,()=>{todayOnly=true;draw();void load(false,true);});
        // 2026-12-30: 키움 분봉 한도 초과(429)로 조회가 실패하면 쏠림율이 0으로 남고 다음 사용자 조작까지 회복하지 않았다(오라클 12/29 측정).
        // 429만 짧은 간격으로 최대 3번 자동으로 다시 조회한다. 사용자가 종목 · 모드 · 더 불러오기를 새로 시작하면(state.request가 바뀜) 취소한다.
        const retryDelays = () => window.rankChartRetryDelays || [3000, 8000, 15000];
        let retryTimer = null, retryCount = 0;
        async function load(append = false, refresh = false, retrying = false) {
            if(window.rankManagedChartRefresh && !window.rankChartRefreshStarted)return;
            if (!state.selection || (append && state.busy)) return;
            let recover = false;
            clearTimeout(retryTimer); if (!retrying) retryCount = 0;
            if(append){window.RankChartAxis.showHistory();todayOnly=false;}else if(!refresh){todayOnly=true;}
            state.historyError='';
            const previous = { points: state.points, start: state.start, visible: state.visible };
            if(!append && !refresh){heldView=heldView||state.points.length>0;state.points=[];state.start=0;state.visible=0;}
            state.controller?.abort();
            const controller = new AbortController();
            state.controller = controller;
            const request = ++state.request;
            state.busy = true; state.hover = null; tooltip.hidden = true;
            if (state.drag && canvas.hasPointerCapture(state.drag.pointerId)) canvas.releasePointerCapture(state.drag.pointerId);
            state.drag = null;
            if (!append && !refresh) { state.cursor = null; state.hasMore = false; }
            status.textContent = '';
            draw();
            try {
                void loadIndependentPrices(append);
                const response = await (window.RankChartCache?.fetch || fetch)(combined ? state.mode === 'minute' ? '/api/ls-concentration-chart' : '/api/concentration-chart' : window.rankIndependentClient && state.mode === 'minute' ? '/api/ls-concentration-chart' : '/api/concentration-chart', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code: state.selection.code, mode: state.mode, interval: state.interval, cursor: append ? state.cursor : null, ...(!append && windowBase && state.mode === 'minute' ? { base_dt: windowBase } : {}) }),
                    signal: controller.signal
                });
                const result = await response.json();
                if (request !== state.request) return;
                if (!response.ok || !result.success) throw Object.assign(new Error(result.error || '차트 조회 실패'), { status: response.status });
                const prices=new Map(state.points.map(p=>[p.time,p]));
                const freshPoints = result.points.map(p=>({...prices.get(p.time),...p}));
                if (append) {
                    state.points = [...new Map([...previous.points,...state.points,...freshPoints].map(p=>[p.time,p])).values()].sort((a,b)=>a.time.localeCompare(b.time));
                } else if (refresh && previous.points.length && result.points.length) {
                    const earliest = result.points[0].time;
                    state.points = [...previous.points.filter(point => point.time < earliest), ...freshPoints];
                } else {
                    state.points = refresh && !result.points.length ? state.points : [...new Map([...state.points,...freshPoints].map(p=>[p.time,p])).values()].sort((a,b)=>a.time.localeCompare(b.time));
                }
                // 자동 갱신(refresh)은 첫 쪽만 다시 받는다. 이미 더 과거 쪽까지 받아 두었으면 다음 쪽 커서를 첫 쪽 것으로 되돌리지 않는다
                // (2026-11-23 오라클 측정: 과거 구간을 다 채운 뒤 갱신이 커서를 구간 끝 날짜로 되돌려, 더 불러오기가 구간 11쪽을 다시 받았다).
                retryCount = 0;
                const keepCursor = refresh && previous.points.length && result.points.length && previous.points[0].time < result.points[0].time;
                if (!keepCursor) { state.cursor = result.cursor; state.hasMore = result.has_more; }
                state.historyProgress=result.history_progress;state.historyError=result.partial ? result.notice || '거래대금 일부 조회 실패' : '';
                state.visible = state.points.length; state.start = 0;
                if (refresh && previous.visible < previous.points.length) {
                    state.visible = Math.min(previous.visible, state.points.length);
                    const anchor = previous.points[previous.start]?.time;
                    const anchoredStart = state.points.findIndex(point => point.time >= anchor);
                    state.start = previous.start + previous.visible === previous.points.length
                        ? state.points.length - state.visible
                        : Math.max(0, Math.min(state.points.length - state.visible, anchoredStart < 0 ? previous.start : anchoredStart));
                }

                market.textContent = result.market === 'K' ? '코스피' : '코스닥';
                window.setRankCardConnection?.('#' + chartKey + 'ChartPanel', !result.partial);
                const valid = state.points.filter(point => point.value != null).length;
                const notices = window.RankSupplyGuide?.loadingWarnings(panel, state.mode, result.notice ? [result.notice] : []) || (result.notice ? [result.notice] : []);
                const loadNotice = notices.join(' · ');
                // 누락은 정규장 분만 센다(2026-11-24). 서버가 NXT 시간대 봉에 regular_session:false를 붙인다(그 시간엔 시장 거래대금이 원래 없음).
                // 어느 쪽이 비었는지 나눠 적는다(2026-11-25 오라클 측정: 오늘 11:20은 종목 거래대금이 비었는데 "시장 거래대금 1개 누락"으로 보였다).
                // 최근 3분은 아직 거래대금을 모으는 중이라 세지 않는다(2026-11-27 오라클 장중 측정: 09:57에 09:55 · 09:56 두 분이 비어 "시장 거래대금 2개 시점 누락"이
                // 계속 떠 있었다). 둘 다 빈 분은 "종목 · 시장 거래대금"으로 적는다(예전엔 시장 쪽으로만 셌다).
                const recent = new Date(Date.now() + 9 * 3600000 - 3 * 60000).toISOString().replace(/\D/g, '').slice(0, 12) + '00';
                const gaps = state.points.filter(point => point.value == null && point.regular_session !== false && String(point.time) < recent);
                const bothMissing = gaps.filter(point => point.stock_turnover === null && point.market_turnover === null).length;
                const stockMissing = gaps.filter(point => point.stock_turnover == null && point.market_turnover != null).length, marketMissing = gaps.length - stockMissing - bothMissing;
                const missingText = [bothMissing ? `종목 · 시장 거래대금 ${bothMissing.toLocaleString()}개` : '', marketMissing ? `시장 거래대금 ${marketMissing.toLocaleString()}개` : '', stockMissing ? `종목 거래대금 ${stockMissing.toLocaleString()}개` : ''].filter(Boolean).join(' · ');
                status.textContent = result.history_pending ? '시장 과거 데이터가 더 필요합니다. 추가 조회 버튼을 눌러 주세요.'
                    : result.partial && loadNotice ? loadNotice : !state.points.length ? '표시할 데이터가 없습니다.' : !valid ? '같은 날짜·시간의 시장 거래대금이 없어 계산할 수 없습니다.'
                    : loadNotice || (missingText ? `${missingText} 시점 누락 · 쏠림율 계산 불가` : '');
            } catch (error) {
                if (request !== state.request || error.name === 'AbortError') return;
                state.historyError=error.message;
                const rateLimited = error.status === 429 || /status code 429/.test(error.message);
                const retryDelay = rateLimited && (!refresh || retrying) ? retryDelays()[retryCount] : undefined;
                window.setRankCardConnection?.('#' + chartKey + 'ChartPanel', false);
                if (!append && !refresh) { state.points = state.points.filter(p=>Number.isFinite(p.stock_price)); state.start = 0; state.visible = state.points.length; }
                status.textContent = `${error.message} · ${retryDelay !== undefined ? `증권사 호출 한도 초과 · ${Math.round(retryDelay / 1000 * 10) / 10}초 뒤 자동으로 다시 조회합니다(${retryCount + 1}/${retryDelays().length}).` : refresh ? '다음 갱신 주기에 다시 조회합니다.' : append ? '추가 조회 버튼으로 다시 시도하세요.' : '일/분 버튼으로 다시 시도하세요.'}`;
                if (retryDelay !== undefined) { retryCount++; retryTimer = setTimeout(() => { if (request === state.request && !state.busy) void load(append, !append, true); }, retryDelay); }
                if (error.message.includes('만료')) { state.cursor = null; state.hasMore = false; }
                // 2026-11-16: the server forgot the history cursor (30 minutes or a restart). Read the first page again for a new
                // session (keeping the minutes already shown); the history read then continues from it.
                if (append && error.status === 410 && !state.cursorRecovered) { state.cursorRecovered = true; recover = true; }
            } finally {
                if (request === state.request) { state.busy = false; heldView = false; sharedRevision++; draw(); flushRefresh(); }
            }
            if (recover && request === state.request) { status.textContent = ''; await load(false, true); }
            else if (!append && request === state.request && state.cursor) state.cursorRecovered = false;
        }
        window[api('refreshConcentrationChart')] = () => {
            restoreSelection();
            if (!state.selection) return;
            if (state.busy || state.drag || (typeof isCapturing !== 'undefined' && isCapturing)) { refreshPending = true; return; }
            refreshPending = false;
            return load(false, true);
        };
        window[api('getRankChartState')] = () => ({ selection: state.selection, mode: state.mode, interval: state.interval,
            points: state.points, cursor: state.cursor, hasMore: state.hasMore, busy: state.busy,
            market: market.textContent, status: status.textContent, revision: sharedRevision });
        window[api('applyRankChartState')] = data => {
            if (!data || !Array.isArray(data.points)) return;
            const changed = state.selection?.code !== data.selection?.code || state.mode !== data.mode || state.interval !== data.interval;
            const atEnd = state.start + state.visible >= state.points.length;
            Object.assign(state, { selection: data.selection, mode: data.mode, interval: data.interval, points: data.points,
                cursor: data.cursor, hasMore: data.hasMore, busy: data.busy });
            if (changed || !state.visible) { state.start = 0; state.visible = state.points.length; }
            else { state.visible = Math.min(state.visible, state.points.length); state.start = atEnd ? state.points.length - state.visible : Math.min(state.start, state.points.length - state.visible); }
            // Shared snapshots keep arriving while a manual stock query is being
            // edited. Keep that draft separate from the selected chart stock.
            if (document.activeElement !== name) name.value = state.selection?.name || '';
            market.textContent = data.market || ''; status.textContent = data.status || '';
            if(changed){todayOnly=true;}selectedRows(); draw();
        };
        window[api('selectRankChartStock')] = stock => chooseStock(stock);
        window[api('setRankChartQuery')] = (selection, mode, interval, followSelection) => {
            const changed = state.mode !== mode || state.interval !== interval || (followSelection && state.selection?.code !== selection?.code);
            state.mode = mode === 'minute' ? 'minute' : 'day'; state.interval = scopes.includes(Number(interval)) ? Number(interval) : 1;
            if (followSelection && selection && /^[0-9A-Za-z]{6}$/.test(selection.code)) {
                state.selection = selection;
                if (document.activeElement !== name) name.value = selection.name;
            }
            if (changed) { selectedRows(); saveDisplaySettings(); load(); }
        };
        let lookupVersion = 0;
        const suggestions = get('concentrationStockSuggestions');
        let suggestionVersion = 0, suggestionTimer, suggestionRows = [], activeSuggestion = -1, lastSuggestionQuery = null;
        function hideSuggestions() {
            suggestionVersion++; clearTimeout(suggestionTimer); suggestions.hidden = true;
            name.setAttribute('aria-expanded', 'false'); name.removeAttribute('aria-activedescendant');
            suggestionRows = []; activeSuggestion = -1; lastSuggestionQuery = null;
        }
        function chooseStock(stock) {
            const restoreRange=state.mode==='minute'?window.RankChartAxis.minuteDomain():window.RankChartAxis.dailyDomain();
            const selectionChanged=state.selection?.code!==stock.code;
            lookupVersion++; hideSuggestions();
            state.selection = { code: stock.code, name: stock.name };
            rememberSelection();
            name.value = stock.name; market.textContent = stock.etf ? 'ETF' : stock.market === 'K' ? '코스피' : stock.market === 'Q' ? '코스닥' : '-';
            panel.querySelector('.rank-selection-history-notice')?.remove();
            selectedRows(); void load().then(()=>{if(state.selection?.code===stock.code)return window.RankChartAxis.restoreHistoryRange(chartKey,restoreRange);});
            document.dispatchEvent(new CustomEvent('rank-concentration-selection', { detail: { source: chartKey, stock } }));
            if(selectionChanged)saveDisplaySettings();
        }
        function highlightSuggestion(index) {
            activeSuggestion = index;
            [...suggestions.children].forEach((item, i) => item.setAttribute('aria-selected', String(i === index)));
            const item = suggestions.children[index];
            if (item) { name.setAttribute('aria-activedescendant', item.id); item.scrollIntoView({ block: 'nearest' }); }
        }
        // Korean IME keeps the last syllable composing until another key is pressed.
        // Search completed syllables immediately, excluding standalone consonants/vowels.
        const suggestionQuery = () => name.value.replace(/[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff]/g, '').trim();
        name.addEventListener('input', () => {
            const query = suggestionQuery();
            if (query === lastSuggestionQuery) return;
            lookupVersion++; hideSuggestions();
            const version = suggestionVersion;
            if (!query) return;
            lastSuggestionQuery = query;
            suggestionTimer = setTimeout(async () => {
                try {
                    const response = await (window.RankChartCache?.fetch || fetch)(`/api/concentration-stocks?q=${encodeURIComponent(query)}`);
                    const result = await response.json();
                    if (version !== suggestionVersion || suggestionQuery() !== query || document.activeElement !== name) return;
                    if (!response.ok || !result.success) throw new Error(result.error || '종목 검색 실패');
                    suggestionRows = result.stocks; suggestions.replaceChildren();
                    suggestionRows.forEach((stock, i) => {
                        const item = document.createElement('div'); item.id = `${chartKey}-stock-suggestion-${i}`;
                        item.setAttribute('role', 'option'); item.setAttribute('aria-selected', 'false');
                        item.textContent = `${stock.name} (${stock.code}) · ${stock.etf ? 'ETF' : stock.market === 'K' ? '코스피' : '코스닥'}`;
                        item.addEventListener('mousedown', event => { event.preventDefault(); chooseStock(stock); });
                        suggestions.appendChild(item);
                    });
                    suggestions.hidden = !suggestionRows.length; name.setAttribute('aria-expanded', String(!suggestions.hidden));
                } catch (error) { if (version === suggestionVersion) { lastSuggestionQuery = null; status.textContent = error.message; } }
            }, 120);
        });
        // Some IMEs update their composition before emitting a normal input event.
        // Read the input after the browser applies that composition to its value.
        name.addEventListener('compositionupdate', () => requestAnimationFrame(() => {
            if (document.activeElement === name) name.dispatchEvent(new Event('input'));
        }));
        name.addEventListener('compositionend', () => name.dispatchEvent(new Event('input')));
        name.addEventListener('blur', () => {
            hideSuggestions();
            name.value = state.selection?.name || '';
        });
        name.addEventListener('keydown', event => {
            // Arrow navigation works even while the IME finalizes its last syllable.
            if (event.isComposing && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            if (event.key === 'Escape') { hideSuggestions(); return; }
            if (suggestions.hidden) return;
            if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                event.preventDefault();
                highlightSuggestion(activeSuggestion < 0 ? (event.key === 'ArrowDown' ? 0 : suggestionRows.length - 1)
                    : (activeSuggestion + (event.key === 'ArrowDown' ? 1 : -1) + suggestionRows.length) % suggestionRows.length);
            } else if (event.key === 'Enter' && activeSuggestion >= 0) {
                event.preventDefault(); event.stopImmediatePropagation(); chooseStock(suggestionRows[activeSuggestion]);
            }
        });

        name.addEventListener('keydown', async event => {
            if (event.key !== 'Enter' || event.isComposing) return;
            event.preventDefault();
            const query = name.value.trim();
            const version = ++lookupVersion;
            if (!query) { status.textContent = '종목명 또는 종목코드를 입력하세요.'; return; }
            try {
                const response = await (window.RankChartCache?.fetch || fetch)(`/api/concentration-stock?q=${encodeURIComponent(query)}`);
                const result = await response.json();
                if (version !== lookupVersion || name.value.trim() !== query) return;
                if (!response.ok || !result.success) throw new Error(result.error || '종목 조회 실패');
                chooseStock(result.stock);
            } catch (error) {
                if (version === lookupVersion) status.textContent = error.message;
            }
        });
        function selectRow(row) {
            chooseStock({ code: row.dataset.chartCode, name: decodeURIComponent(row.dataset.chartName), market: row.dataset.chartMarket });
        }
        document.getElementById('tab_rank').addEventListener('click', event => {
            const row = event.target.closest('tr[data-chart-code]');
            if (row) selectRow(row);
        });
        document.getElementById('tab_rank').addEventListener('keydown', event => {
            const row = event.target.closest('tr[data-chart-code]');
            if (row && ['Enter', ' '].includes(event.key)) { event.preventDefault(); selectRow(row); }
        });
        panel.querySelectorAll('[data-chart-mode]').forEach(button => button.addEventListener('click', () => {
            restoreSelection();
            if (button.dataset.chartMode === 'minute' && state.mode !== 'minute') state.interval = 1;
            state.mode = button.dataset.chartMode; updateControls(); saveDisplaySettings(); load();
        }));
        window.RankChartAxis.registerHistoryLoader(chartKey,()=>state.hasMore?load(true):loadIndependentPrices(true),()=>state.busy,()=>({hasMore:!!state.selection && !!(state.hasMore || hasPriceHistory()),cursor:[state.cursor,priceCursor].join(':'),progress:state.historyProgress,error:state.historyError,identity:state.selection?.code,ensureRange:ensurePriceRange,seek:state.mode==='minute'?seekWindow:undefined,leaveWindow}));
        more.addEventListener('click', () => window.RankChartAxis.requestHistory(state.mode));
        function zoom(factor, anchor = .5) {
            if (!state.points.length) return;
            const previousCount = state.visible;
            state.visible = Math.min(state.points.length, Math.max(Math.min(10, state.points.length), Math.round(state.visible * factor)));
            state.start = Math.max(0, Math.min(state.points.length - state.visible, Math.round(state.start + anchor * (previousCount - state.visible))));
            state.hover = null; tooltip.hidden = true; draw(); flushRefresh();
        }
        zoomIn.addEventListener('click', () => zoom(0.5));
        zoomOut.addEventListener('click', () => zoom(2));
        slider.addEventListener('input', () => { state.start = Number(slider.value); state.hover = null; tooltip.hidden = true; draw(); });
        const dragX = event => Math.max(geometry.plot.left, Math.min(geometry.plot.right,
            event.clientX - event.currentTarget.getBoundingClientRect().left));
        [canvas, candleCanvas].forEach(surface => {
        surface.addEventListener('wheel', event => {
            if (!geometry?.points.length || state.drag || state.busy || !event.deltaY) return;
            const px = event.clientX - surface.getBoundingClientRect().left;
            const left = geometry.plot.left, right = geometry.plot.right;
            if (px < left || px > right) return;
            event.preventDefault(); zoom(event.deltaY < 0 ? .8 : 1.25, (px - left) / (right - left));
        }, { passive: false });
        surface.addEventListener('pointerdown', event => {
            if (event.button !== 0 || state.busy || !geometry?.points.length) return;
            if (state.drag) return;
            const graph = surface === candleCanvas ? candleGeometry : geometry;
            if (!graph) return;
            const bounds = surface.getBoundingClientRect();
            const offsetX = event.clientX - bounds.left;
            const offsetY = event.clientY - bounds.top;
            if (offsetX < geometry.plot.left || offsetX > geometry.plot.right || offsetY < graph.plot.top || offsetY > graph.plot.bottom) return;
            state.drag = { surface, pointerId: event.pointerId, startX: dragX(event), endX: dragX(event), start: state.start, visible: state.visible };
            state.hover = null; tooltip.hidden = true;
            surface.setPointerCapture(event.pointerId);
            draw();
        });
        surface.addEventListener('pointermove', event => {
            if (!state.drag || state.drag.surface !== surface || state.drag.pointerId !== event.pointerId) return;
            state.drag.endX = dragX(event);
            draw();
        });
        surface.addEventListener('pointerup', event => {
            if (!state.drag || state.drag.surface !== surface || state.drag.pointerId !== event.pointerId) return;
            const drag = state.drag;
            drag.endX = dragX(event);
            state.drag = null;
            if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
            if (Math.abs(drag.endX - drag.startX) > 10) {
                if(drag.endX<drag.startX){state.start=0;state.visible=state.points.length;}
                window.RankChartAxis.selectViewport(chartKey,(drag.startX-geometry.plot.left)/(geometry.plot.right-geometry.plot.left),(drag.endX-geometry.plot.left)/(geometry.plot.right-geometry.plot.left));
            }
            state.hover = null; tooltip.hidden = true; draw(); flushRefresh();
        });
        function cancelDrag() {
            if (!state.drag || state.drag.surface !== surface) return;
            state.drag = null; state.hover = null; tooltip.hidden = true; draw(); flushRefresh();
        }
        surface.addEventListener('pointercancel', cancelDrag);
        surface.addEventListener('lostpointercapture', cancelDrag);
        });
        window.RankChartAxis.registerHover(chartKey,()=>state.mode,()=>geometry?.points[state.hover]?.time,key=>{
            const index=geometry?.points.findIndex(p=>window.RankChartAxis.matchesHover(p.time,key,state.mode)) ?? -1;
            state.hover=index<0?null:index;candlePointerY=null;tooltip.hidden=true;candleTooltip.hidden=true;draw();
        });
        function hoverChart(event) {
            if (state.busy || state.drag || !geometry?.points.length) return;
            candlePointerY = event.currentTarget === candleCanvas ? event.clientY - candleCanvas.getBoundingClientRect().top : null;
            const { plot, points, x, width } = geometry;
            const offset = event.clientX - event.currentTarget.getBoundingClientRect().left;
            if (offset < plot.left || offset > plot.right) { clearHover(); return; }
            const index = points.reduce((best,_,i)=>Math.abs(x(i)-offset)<Math.abs(x(best)-offset)?i:best,0);
            const point = points[index]; state.hover = index;
            const change = candleChange(point);
            const date = `${point.time.slice(0,4)}-${point.time.slice(4,6)}-${point.time.slice(6,8)}`;
            const text = `${date}${state.mode === 'minute' ? ` ${formatTime(point.time)}` : ''} · 쏠림율 ${point.value == null ? '-' : `${point.value.toFixed(1)}%`} · 상승률 ${change == null ? '-' : `${change > 0 ? '+' : ''}${change.toFixed(1)}%`}`;
            tooltip.textContent = text;
            tooltip.hidden = false;
            candleTooltip.hidden = true;
            draw();
        }
        function clearHover() { state.hover = null; candlePointerY = null; tooltip.hidden = true; candleTooltip.hidden = true; draw(); }
        [canvas, candleCanvas].forEach(surface => {
            surface.addEventListener('mousemove', hoverChart);
            surface.addEventListener('mouseleave', clearHover);
        });
        const observer = new MutationObserver(selectedRows);
        ['transactionBody', 'tableBody', 'efriendTableBody'].forEach(id => {
            const body = document.getElementById(id); if (body) observer.observe(body, { childList: true });
        });
        const transactionPanel = document.getElementById('transactionTable')?.closest('.panel');
        function matchTransactionWidth() {
            const width = transactionPanel?.getBoundingClientRect().width;
            if (width > 0 && panel.style.getPropertyValue('--concentration-base-width') !== `${width}px`) {
                panel.style.setProperty('--concentration-base-width', `${width}px`);
            }
        }
        let resizeFrame = null;
        function scheduleChartResize() {
            if (resizeFrame !== null) return;
            resizeFrame = requestAnimationFrame(() => {
                resizeFrame = null;
                matchTransactionWidth();
                draw();
            });
        }
        if (transactionPanel) new ResizeObserver(scheduleChartResize).observe(transactionPanel);
        matchTransactionWidth();
        new ResizeObserver(scheduleChartResize).observe(chartArea);
        document.addEventListener('rank-concentration-selection', event => {
            if (event.detail.source !== chartKey && event.detail.stock?.code !== state.selection?.code) chooseStock(event.detail.stock);
        });
        if(combined || window.rankIndependentClient)document.addEventListener('rank-stock-supply-selection',event=>{
            if(event.detail?.code===state.selection?.code)return;
            const stock=event.detail?.stock || (window.getRankCombinedSupplyState || window.getRankSupplyState)?.()?.config?.archive?.find(stock=>stock.code===event.detail?.code);
            if(validSelection(stock))chooseStock(stock);
        });
        restoreSelection();selectedRows(); draw();
    }
})();
