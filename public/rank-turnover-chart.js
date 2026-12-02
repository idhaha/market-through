(() => {
    'use strict';
    function initialize(broker = '') {
        if (broker && window.rankIndependentClient) return;
        const combined = broker === 'combined';
        // 만드는 카드: 독립창 기본('')과 메인 통합('combined'). 증권사별 비교 카드는 2026-11-22 정리.
        const suffix = combined ? 'CombinedTurnover' : 'Turnover';
        const panelId = `rank${suffix}ChartPanel`,axisId = broker ? `${broker}Turnover` : 'turnover';
        const api = name => name.replace('Turnover',suffix);
        const endpoint = '/api/turnover/chart';
        // 쏠림율 카드 줄에 붙인다(단독 ADR 카드는 2026-11-21에 지웠다).
        const anchor = document.getElementById('combinedConcentrationChartPanel') || document.getElementById('concentrationChartPanel');
        if (!anchor?.closest('.rank-chart-row') || document.getElementById(panelId)) return;
        const panel = document.createElement('section');
        panel.id = panelId; panel.className = 'panel rank-adr-panel rank-turnover-panel';
        panel.innerHTML = `<div class="concentration-chart-header"><h2>시장 거래대금${combined ? '' : '(키움)'}</h2><div class="rank-market-choice" role="radiogroup" aria-label="거래대금 시장 선택"><label title="KOSPI"><input type="radio" name="rank-${axisId}-market" value="kospi" checked aria-label="KOSPI">KSP</label><label title="KOSDAQ"><input type="radio" name="rank-${axisId}-market" value="kosdaq" aria-label="KOSDAQ">KDQ</label></div><div class="turnover-legend"><span data-market="kospi"><span>● KOSPI</span><output data-latest="kospi">—</output></span><span data-market="kosdaq"><span>● KOSDAQ</span><output data-latest="kosdaq">—</output></span></div></div><div class="rank-adr-controls"><button type="button" data-mode="day" class="active">일</button><button type="button" data-mode="minute">1분봉</button><button type="button" data-more class="concentration-icon-button" aria-label="거래대금 과거 추가조회" title="과거 데이터 더 불러오기" disabled>▥+</button><button type="button" class="concentration-candle-toggle" aria-expanded="false">캔들차트</button></div><div class="turnover-hover-info" aria-live="off"></div><div class="rank-adr-area"><canvas role="img" aria-label="코스피 코스닥 거래대금 차트"></canvas><div class="concentration-tooltip" hidden></div></div><div class="rank-adr-candle-area" hidden><canvas role="img" aria-label="선택 시장 지수 캔들차트"></canvas></div><div class="concentration-chart-footer rank-adr-zoom"><input type="range" min="0" max="0" value="0" aria-label="거래대금 과거 구간 이동" disabled><div class="concentration-controls"><button type="button" aria-label="거래대금 차트 축소">−</button><button type="button" aria-label="거래대금 차트 확대">+</button></div></div><p role="status" class="rank-adr-status"></p>`;
        anchor.closest('.rank-chart-row').append(panel);
        window.RankSupplyGuide?.attach(panel, 'turnover', broker || 'kiwoom');
        panel.querySelector('.rank-adr-controls').append(panel.querySelector('.turnover-legend'));
        const latestDate = document.createElement('span');
        latestDate.className = 'turnover-latest-date'; latestDate.textContent = '—';
        panel.querySelector('.turnover-legend').prepend(latestDate);
        let selectedMarket = 'kospi';
        const canvas = panel.querySelector('.rank-adr-area canvas'), ctx = canvas.getContext('2d');
        const candleArea = panel.querySelector('.rank-adr-candle-area'), candle = candleArea.querySelector('canvas'), cc = candle.getContext('2d');
        const tip = panel.querySelector('.turnover-hover-info'), status = panel.querySelector('[role="status"]'), slider = panel.querySelector('input[type="range"]');
        const [out, into] = panel.querySelectorAll('.concentration-controls button');
        const colors = {kospi:'#339af0',kosdaq:'#e11d48'}, names = {kospi:'KOSPI',kosdaq:'KOSDAQ'};
        let data = {kospi:[],kosdaq:[]};
        // Minute view compares the day's cumulative turnover with the average of the 5 trading days before that day.
        let dailyTurnover = {kospi:[],kosdaq:[]}, dailyTurnoverDay = '', dailyTurnoverJob = null;
        let mode = 'day', dates = [], start = 0, count = null, controller, hover = null, geometry, drag = null, refreshPending = false;
        let candlePointerY = null;
        let priceController,priceKey='',pricePending='',priceBusy=false;
        async function loadPrices(){
            if(candleArea.hidden)return;
            const domain=mode==='minute'?window.RankChartAxis.minuteDomain():window.RankChartAxis.dailyDomain();
            const from=((mode==='minute' && domain && window.RankChartAxis.minuteRequestFirst?.(domain.first)) || domain?.first || dateKey(Date.now()-180*86400000)).slice(0,10).replaceAll('-','');
            const to=(domain?.last || dateKey(Date.now())).slice(0,10).replaceAll('-','');
            const identity=`${selectedMarket}:${mode}`,key=`${identity}:${from}:${to}`;
            // 받는 중인 범위가 덮으면 묻지 않는다. 받아 둔 범위는 오늘이 들지 않았을 때만(이 카드는 갱신 때 키를 비우지 않아, 범위가 바뀔 때 오늘 봉을 새로 받는다).
            if(key===priceKey || key===pricePending || window.RankChartAxis.rangeCovers?.(pricePending,key) || priceKey.split(':').at(-1)<dateKey(Date.now()).replaceAll('-','') && window.RankChartAxis.rangeCovers?.(priceKey,key))return;
            priceController?.abort();const current=priceController=new AbortController(),market=selectedMarket;
            pricePending=key;priceBusy=true;
            try{
                const response=await (window.RankChartAxis.sharedFetch || window.RankChartCache?.fetch || fetch)(`/api/adr/candles?market=${market}&mode=${mode}&from=${from}&to=${to}`,{signal:current.signal});
                const result=await response.json();
                if(current!==priceController || identity!==`${selectedMarket}:${mode}`)return;
                if(!response.ok)throw Error(result.error || 'Price query failed');
                const merged=new Map(data[market].map(p=>[p.t,p]));
                for(const p of result.points || [])merged.set(p.t,{...merged.get(p.t),...p});
                data[market]=[...merged.values()].sort((a,b)=>a.t-b.t);
                dates=[...new Set(Object.values(data).flat().map(p=>p.t))].sort((a,b)=>a-b);
                priceKey=key;
            }catch(error){if(error.name!=='AbortError' && current===priceController)candle.title=error.message;}
            finally{if(current===priceController){pricePending='';priceBusy=false;draw();}}
        }
        const dateKey = t => window.RankChartAxis?.kstDay ? window.RankChartAxis.kstDay(t) : new Date(t + 9 * 3600000).toISOString().slice(0,10);
        function fiveDayAverage(market, day) {
            const days = dailyTurnover[market].filter(p => dateKey(p.t) < day && Number.isFinite(p.market_turnover) && p.market_turnover > 0).slice(-5);
            return days.length === 5 ? days.reduce((sum, p) => sum + p.market_turnover, 0) / 5 : null;
        }
        function loadDailyTurnover() {
            const day = dateKey(Date.now());
            if (dailyTurnoverDay === day || dailyTurnoverJob) return dailyTurnoverJob;
            dailyTurnoverJob = (async () => {
                try {
                    const response = await (window.RankChartCache?.fetch || fetch)(`${combined ? '/api/turnover/chart' : endpoint}?mode=day&cursor=`);
                    const result = await response.json();
                    if (!response.ok || !result.markets) return;
                    dailyTurnover = {kospi:[...(result.markets.kospi || [])].sort((a,b)=>a.t-b.t),kosdaq:[...(result.markets.kosdaq || [])].sort((a,b)=>a.t-b.t)};
                    dailyTurnoverDay = day; if (mode === 'minute') draw();
                } catch {} finally { dailyTurnoverJob = null; }
            })();
            return dailyTurnoverJob;
        }
        function surface(c, context) {
            const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
            c.width = Math.round(w*dpr); c.height = Math.round(h*dpr); context.setTransform(dpr,0,0,dpr,0,0); context.clearRect(0,0,w,h);
            context.font = '12px Inter, sans-serif'; return {w,h};
        }
        window.RankChartAxis.registerHover(axisId,()=>mode,()=>hover,key=>{
            hover=geometry?.visible.find(t=>window.RankChartAxis.matchesHover(t,key,mode)) ?? null;
            candlePointerY=null;tip.hidden=true;draw();
        });
        function renderHoverInfo(){if(hover==null){tip.hidden=true;return;}tip.replaceChildren(document.createTextNode(dateKey(hover)+(mode==='minute'?' '+new Date(hover+9*3600000).toISOString().slice(11,16):'')));
        ['kospi','kosdaq'].forEach(m=>{
            const p=data[m].find(p=>p.t===hover), amount=p?.market_turnover;
            const label=document.createElement('span');label.textContent=names[m];label.style.color=colors[m];
            const average=mode==='minute'?fiveDayAverage(m,dateKey(hover)):null;
            const ratio=Number.isFinite(average)&&Number.isFinite(amount) ? `(5일평균대비 ${(amount/average*100).toFixed(1)}%)` : '';
            tip.append(' · ',label,Number.isFinite(amount)?` ${(amount/1e12).toFixed(1)}조원${ratio}`:' —');
        });tip.hidden=false;}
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
            renderHoverInfo();
            window.RankChartAxis.loadingBar(canvas.parentElement,loading,'거래대금');
            window.RankChartAxis.loadingBar(candleArea,priceBusy,'캔들');
            window.RankChartAxis.candleLabel(candleArea,selectedMarket==='kosdaq'?'KOSDAQ':'KOSPI');
            {const view=window.RankChartAxis.sharedRange(axisId,dates,t=>t,mode,start,count,draw);start=view.start;count=view.count;}
            const n = Math.min(dates.length,count ?? dates.length); start = Math.max(0,Math.min(start,dates.length-n));
            const visible = dates.slice(start,start+n), indices = new Map(visible.map((t,i) => [t,i]));
            slider.max = String(dates.length-n); slider.value = String(start); slider.disabled = n >= dates.length;
            window.RankChartAxis.updateSlider(axisId,slider);
            into.disabled = n <= 10; out.disabled = n >= dates.length;
            const {w,h} = surface(canvas,ctx), left = 16, top = 10, bottom = h-34;
            const rows = Object.fromEntries(Object.keys(data).map(m => [m,data[m].filter(p => indices.has(p.t))]));
            const selected = rows[selectedMarket].filter(window.RankChartAxis.validCandle);
            const highestCandle = selected.reduce((highest, point) => Math.max(highest, Number(point.high) || 0), 0);
            const candleAxisWidth = candleArea.hidden || !selected.length ? 0 : ctx.measureText(Math.round(highestCandle).toLocaleString('ko-KR')).width;
            const right = w - Math.max(58, candleAxisWidth + 18);
            if (right <= left || bottom <= top) return;
            const sessionX=window.RankChartAxis.sessionX(visible,t=>t,left,right,mode==='minute',mode==='day');
            const x = t => sessionX?sessionX(t):left + indices.get(t)/Math.max(1,n-1)*(right-left);
            const values = Object.values(rows).flat().filter(p => Number.isFinite(p.market_turnover)).map(p => p.market_turnover/1e12);
            // The guide line uses the latest session shown for the selected market.
            const latestDay = mode === 'minute' && rows[selectedMarket].length ? dateKey(rows[selectedMarket].at(-1).t) : '';
            const average = latestDay ? fiveDayAverage(selectedMarket, latestDay) : null;
            const benchmarks = Number.isFinite(average) ? [average/1e12] : [];
            const max = Math.max(10,Math.ceil(Math.max(0,...values,...benchmarks)/10)*10), y = v => bottom-v/max*(bottom-top);
            const style = getComputedStyle(panel), muted = style.getPropertyValue('--text-muted').trim(), border = '#b8c1cc';
            ctx.textAlign = 'left'; ctx.fillStyle = muted;
            for (let v=0;v<=max;v+=10) { ctx.strokeStyle=border; ctx.setLineDash([3,5]); ctx.beginPath(); ctx.moveTo(left,y(v)); ctx.lineTo(right,y(v)); ctx.stroke(); ctx.textAlign='right'; ctx.fillText(`${v}조`,w-4,y(v)+4); }
            ctx.setLineDash([]);
            if (Number.isFinite(average)) {
                const benchmark = average/1e12;
                ctx.save();ctx.strokeStyle='#f97316';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(left,y(benchmark));ctx.lineTo(right,y(benchmark));ctx.stroke();
                const label=`5일평균 ${benchmark.toFixed(1)}조`, lineY=y(benchmark);
                ctx.font='bold 11px Arial';ctx.textAlign='right';
                const labelY=lineY-top>=25 ? lineY-10 : lineY+18;
                const labelWidth=ctx.measureText(label).width, labelRight=right-4;
                ctx.fillStyle=getComputedStyle(panel).getPropertyValue('--bg-primary').trim() || '#fff';
                ctx.fillRect(labelRight-labelWidth-4,labelY-12,labelWidth+8,16);
                ctx.fillStyle='#f97316';ctx.fillText(label,labelRight,labelY);ctx.restore();
            }
            const ticks = window.RankChartAxis.eightTick(ctx,window.RankChartAxis.ticks(ctx, visible, t=>t, x, left, right, mode),left,right,mode==='minute',window.RankChartAxis.sessionStartLabel(visible,t=>t));
            function axis(context,height) { context.font='12px Inter, sans-serif'; context.fillStyle=muted; context.textAlign='center'; ticks.forEach(({label,labelX})=>context.fillText(label,labelX,height-8)); }
            const boundaryXs = [];
            visible.forEach((t,i) => {
                const length = mode === 'minute' ? 10 : 7;
                if (i && dateKey(t).slice(0,length) !== dateKey(visible[i-1]).slice(0,length)
                    && (!boundaryXs.length || x(t) - boundaryXs.at(-1) >= 32)) boundaryXs.push(x(t));
            });
            function boundaries(context, upper, lower) {
                if(mode==='minute'){window.RankChartAxis.drawDayBoundaries(context,left,right,upper,lower);return;}
                context.save(); context.strokeStyle='#b8c1cc'; context.lineWidth=1; context.setLineDash([3,5]);
                boundaryXs.forEach(px => {context.beginPath();context.moveTo(px,upper);context.lineTo(px,lower);context.stroke();});context.restore();
            }
            boundaries(ctx,top,bottom);
            axis(ctx,h);
            for (const m of [selectedMarket === 'kospi' ? 'kosdaq' : 'kospi',selectedMarket]) {
                ctx.globalAlpha = m === selectedMarket ? 1 : .22; ctx.strokeStyle=colors[m]; ctx.lineWidth=m === selectedMarket ? 2 : 1.5; ctx.beginPath();
                let connected=false, previousDay=null;
                rows[m].forEach(p => {
                    if (!Number.isFinite(p.market_turnover)) {connected=false;previousDay=null;return;}
                    const day=dateKey(p.t);
                    if (!connected || mode==='minute' && previousDay!==day) ctx.moveTo(x(p.t),y(p.market_turnover/1e12));
                    else ctx.lineTo(x(p.t),y(p.market_turnover/1e12));
                    connected=true;previousDay=day;
                }); ctx.stroke();
                if(mode==='minute'){
                    ctx.save();ctx.setLineDash([3,4]);ctx.beginPath();let observed;
                    rows[m].forEach(p=>{if(!Number.isFinite(p.market_turnover))return;
                        if(observed && window.RankChartAxis.intradayGap(observed.t,p.t,930)){
                            ctx.moveTo(x(observed.t),y(observed.market_turnover/1e12));ctx.lineTo(x(p.t),y(p.market_turnover/1e12));
                        }observed=p;
                    });ctx.stroke();ctx.restore();
                }
                if (rows[m].length === 1 && Number.isFinite(rows[m][0].market_turnover)) {ctx.beginPath();ctx.arc(x(rows[m][0].t),y(rows[m][0].market_turnover/1e12),3,0,Math.PI*2);ctx.fillStyle=colors[m];ctx.fill();}
                const latestTime = data[m].filter(p => Number.isFinite(p.market_turnover)).at(-1)?.t;
                rows[m].forEach(p => {
                    if (!Number.isFinite(p.market_turnover) || p.t !== latestTime && p.t !== hover) return;
                    ctx.fillStyle = p.t === latestTime ? '#f97316' : colors[m];
                    ctx.beginPath(); ctx.arc(x(p.t),y(p.market_turnover/1e12),4,0,Math.PI*2); ctx.fill();
                });
            }
            ctx.globalAlpha=1; ctx.lineWidth=1;
            geometry = {visible,x,left,right,top,bottom};
            drawDrag(ctx, top, bottom);
            if (hover && indices.has(hover)) {ctx.strokeStyle='#000';ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(x(hover),top);ctx.lineTo(x(hover),bottom);ctx.stroke();ctx.setLineDash([]);}
            if (hover && indices.has(hover)) {
                for (const m of ['kospi','kosdaq']) {
                    const point=rows[m].find(p=>p.t===hover);
                    if (Number.isFinite(point?.market_turnover)) drawHoverValue(ctx,{left,right,top,bottom,y},point.market_turnover/1e12,`${(point.market_turnover/1e12).toFixed(1)}조`,colors[m]);
                }
            }
            panel.querySelectorAll('[data-market]').forEach(el => {el.style.color=colors[el.dataset.market];el.querySelector('span').style.opacity='1';});
            panel.querySelectorAll('[data-latest]').forEach(el => {
                const point=data[el.dataset.latest].filter(p=>Number.isFinite(p.market_turnover)).at(-1);
                el.textContent=point?`${(point.market_turnover/1e12).toFixed(1)}조원`:'—';
                el.title=point?new Date(point.t+32400000).toISOString().slice(0,16).replace('T',' ')+' 기준':'관측값 없음';
                let stamp=el.parentElement.querySelector('.turnover-observed-time');
                if(!stamp){stamp=document.createElement('small');stamp.className='turnover-observed-time';el.parentElement.append(stamp);}
                stamp.textContent=mode==='minute' && point ? new Date(point.t+32400000).toISOString().slice(11,16) : '';
            });
            const latestDates = ['kospi','kosdaq'].map(m => {
                const point = data[m].filter(p => Number.isFinite(p.market_turnover)).at(-1);
                return point ? dateKey(point.t) : null;
            });
            const availableDates = [...new Set(latestDates.filter(Boolean))];
            latestDate.textContent = availableDates.length <= 1 ? availableDates[0] || '—'
                : latestDates.map((date, i) => `${names[['kospi','kosdaq'][i]]} ${date || '—'}`).join(' · ');
            if (candleArea.hidden) return;
            const size=surface(candle,cc); axis(cc,size.h);
            if (!selected.length) return;
            const layout=window.RankChartAxis.candleLayout(selected,p=>p.low,p=>p.high,p=>x(p.t),size.h,left,right);
            const lo=layout.minimum,hi=layout.maximum,cy=layout.y,cw=layout.width;
            cc.textAlign='left';
            for(let i=0;i<5;i++){const v=lo+(hi-lo)*i/4;cc.fillStyle=muted;cc.textAlign='right';cc.fillText(Math.round(v).toLocaleString('ko-KR'),size.w-4,cy(v)+4);cc.strokeStyle=border;cc.setLineDash([3,5]);cc.beginPath();cc.moveTo(left,cy(v));cc.lineTo(right,cy(v));cc.stroke();}
            cc.setLineDash([]);
            boundaries(cc,layout.top,layout.bottom);
            cc.lineWidth=1;
            window.RankChartAxis.drawOhlc(cc,selected,p=>x(p.t),cy,cw);
            // 분봉에만 일봉 기준 이평(2026-11-24, docs/MINUTE_DAILY_MA.md): 선택 시장 업종 일봉.
            if(mode==='minute')window.RankDayMa?.draw(cc,{target:`index:${selectedMarket==='kosdaq'?'kosdaq':'kospi'}`,candles:data[selectedMarket].filter(window.RankChartAxis.validCandle),visible:selected,x:p=>x(p.t),y:cy,left,right,top:layout.top,bottom:layout.bottom,redraw:requestDraw});
            if(hover&&indices.has(hover)){cc.strokeStyle='#000';cc.setLineDash([3,3]);cc.beginPath();cc.moveTo(x(hover),layout.top);cc.lineTo(x(hover),layout.bottom);cc.stroke();cc.setLineDash([]);}
            const hovered=selected.find(p=>p.t===hover);
            const price=hovered?.close;
            if(hover&&Number.isFinite(price))drawHoverValue(cc,{left,right,top:layout.top,bottom:layout.bottom,y:cy},price,price.toLocaleString('ko-KR',{minimumFractionDigits:1,maximumFractionDigits:1}),'#000');
            drawDrag(cc,layout.top,layout.bottom);
        }
        function drawHoverValue(context,graph,value,label,color) {
            const py=graph.y(value), badgeY=Math.max(graph.top+10,Math.min(graph.bottom-10,py));
            context.save();context.lineWidth=1;context.strokeStyle=color;context.setLineDash([3,3]);
            context.beginPath();context.moveTo(graph.left,py);context.lineTo(graph.right,py);context.stroke();context.setLineDash([]);
            context.font='bold 11px Arial';context.fillStyle=color;
            const badgeWidth=context.measureText(label).width+12,badgeX=Math.max(0,context.canvas.clientWidth-badgeWidth-4);
            context.fillRect(badgeX,badgeY-10,badgeWidth,20);
            context.fillStyle='#fff';context.textAlign='left';context.textBaseline='middle';context.fillText(label,badgeX+6,badgeY);context.restore();
        }
        function drawDrag(context,top,bottom) {
            if (!drag) return;
            context.fillStyle=drag.endX>=drag.startX?'rgba(51,154,240,.14)':'rgba(225,29,72,.10)';
            context.fillRect(Math.min(drag.startX,drag.endX),top,Math.abs(drag.endX-drag.startX),bottom-top);
        }
        const moreButton = panel.querySelector('[data-more]');
        const icon = document.querySelector('#concentrationMore svg');
        if (icon) moreButton.replaceChildren(icon.cloneNode(true));
        let cursor = null, loading = false;
        const loadedPages = new Map();
        let todayOnly = true;
        window.RankChartAxis.todayButton(panel,'[data-mode="minute"]',()=>mode,()=>{todayOnly=true;draw();void load();});
        async function load(more = false) {
            if(window.rankManagedChartRefresh && !window.rankChartRefreshStarted)return;
            if (loading || more && !cursor) return;
            if (drag) { refreshPending = true; return; }
            if(more){window.RankChartAxis.showHistory();todayOnly=false;}
            refreshPending = false; loading = true; moreButton.disabled = true;
            void loadPrices();
            if (mode === 'minute') void loadDailyTurnover();
            const current = controller = new AbortController();
            const anchor = dates[start], followLatest = start + (count ?? dates.length) >= dates.length;
            status.textContent = '거래대금 조회 중';requestDraw();
            try {
                const keys = more ? [cursor] : [...new Set(['', ...loadedPages.keys()])];
                for (const key of keys) {
                    const response = await (window.RankChartCache?.fetch || fetch)(`${combined ? mode === 'minute' ? '/api/ls-turnover/chart' : '/api/turnover/chart' : endpoint}?mode=${mode}&cursor=${encodeURIComponent(key || '')}`, {signal:current.signal});
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error || '거래대금 조회 실패');
                    if (current !== controller) return;
                    const old = loadedPages.get(key || '');
                    if (old) for (const market of ['kospi','kosdaq']) result.markets[market] = [...new Map([...(old.markets[market] || []), ...(result.markets[market] || [])].map(p=>[p.t,p])).values()];
                    loadedPages.set(key || '', result);
                }
                const pages = [...loadedPages.values()];
                // 더 불러오기는 새로 받은 쪽만 합친다(2026-11-22). 예전엔 쪽마다 받아 둔 모든 쪽을 다시 합치고 정렬해, 과거 구간(22쪽)에서
                // 이 카드의 응답 처리가 오라클에서 2초 넘게 걸렸다. 새 쪽이 모두 더 과거면 앞에 붙이고, 겹치면 예전처럼 합친다.
                const incoming = more ? [loadedPages.get(keys[0] || '')].filter(Boolean) : pages;
                let prepended = more;
                for (const market of ['kospi','kosdaq']) {
                    const fresh = incoming.flatMap(p => p.markets[market] || []).sort((a,b)=>a.t-b.t), old = data[market];
                    if (more && (!fresh.length || !old.length || fresh.at(-1).t < old[0].t) && fresh.every((p,i)=>!i || fresh[i-1].t < p.t)) data[market] = [...fresh, ...old];
                    else { prepended = false; data[market] = [...new Map([...old, ...fresh].map(p => [p.t,p])).values()].sort((a,b)=>a.t-b.t); }
                }
                if (prepended) { const older = [...new Set([...data.kospi, ...data.kosdaq].filter(p => !dates.length || p.t < dates[0]).map(p => p.t))].sort((a,b)=>a-b); dates = [...older, ...dates]; }
                else dates = [...new Set(Object.values(data).flat().map(p=>p.t))].sort((a,b)=>a-b);
                cursor = pages.at(-1)?.cursor || null;
                if (more) { start = 0; count = null; }
                else if (count != null) start = followLatest ? Math.max(0,dates.length-count) : Math.max(0,dates.findIndex(t=>t>=anchor));
                hover = null; tip.hidden = true;
                const rawWarnings = pages.flatMap(p=>p.warnings || []);
                const warnings = window.RankSupplyGuide?.loadingWarnings(panel, mode, rawWarnings) || rawWarnings;
                status.textContent = [dates.length ? `${dateKey(dates[0])} ~ ${dateKey(dates.at(-1))}` : '데이터 없음', ...warnings].join(' · ');
                window.setRankCardConnection?.(panel, !warnings.some(text=>/실패|오류/.test(text)));
            } catch(error) {
                if (error.name !== 'AbortError') { status.textContent = `${error.message}${dates.length ? ' · 이전 데이터 표시' : ''} · 다음 갱신 때 재시도`; window.setRankCardConnection?.(panel,false); }
            } finally {
                loading = false; moreButton.disabled = !cursor; requestDraw();
                if (refreshPending) { refreshPending = false; void load(); }
            }
        }
        window[api('refreshRankTurnoverChart')] = () => load();
        window[api('getRankTurnoverState')] = () => ({mode,selectedMarket,markets:data,cursor,loading});
        // 과거 분봉 구간 보기(2026-11-21, RankChartAxis.showWindow): 분봉 커서는 날짜(YYYYMMDD, 그날 포함)라 그 날짜부터 다시 받는다.
        function clearData(){controller?.abort();priceController?.abort();loading=false;data={kospi:[],kosdaq:[]};dates=[];loadedPages.clear();priceKey='';pricePending='';start=0;count=null;hover=null;tip.hidden=true;}
        function seek(day){clearData();todayOnly=false;cursor=day;draw();}
        window.RankChartAxis.registerHistoryLoader(axisId,()=>load(true),()=>loading,()=>({hasMore:!!cursor,cursor,seek:mode==='minute'?seek:undefined,leaveWindow:mode==='minute'?()=>{clearData();cursor=null;todayOnly=true;void load();}:undefined}));
        moreButton.addEventListener('click',()=>window.RankChartAxis.requestHistory(mode));
        panel.querySelectorAll('[data-mode]').forEach(button=>button.addEventListener('click',()=>{
            if(loading || mode===button.dataset.mode)return;
            mode=button.dataset.mode;todayOnly=true; data={kospi:[],kosdaq:[]}; dates=[]; loadedPages.clear(); cursor=null;
            start=0;count=null;hover=null;tip.hidden=true;
            panel.querySelectorAll('[data-mode]').forEach(el=>el.classList.toggle('active',el===button));
            canvas.setAttribute('aria-label',`코스피 코스닥 ${mode==='minute'?'당일 1분 누적 추정':'일별'} 거래대금 차트`);
            candle.setAttribute('aria-label',`${names[selectedMarket]} 지수 ${mode==='minute'?'1분봉':'일봉'} 캔들차트`);
            window[api('refreshRankTurnoverChart')]();
        }));
        panel.querySelector('.rank-market-choice').addEventListener('change',event=>{selectedMarket=event.target.value;void loadPrices();tip.hidden=true;hover=null;candle.setAttribute('aria-label',`${names[selectedMarket]} 지수 ${mode==='minute'?'1분봉':'일봉'} 캔들차트`);draw();});
        const candleButton = panel.querySelector('.concentration-candle-toggle');
        window[api('getRankTurnoverCandleOpen')] = () => !candleArea.hidden;
        window[api('applyRankTurnoverCandleOpen')] = open => {
            if (candleArea.hidden === (open !== true)) return;
            candleArea.hidden = open !== true;if(open===true)void loadPrices();
            candleButton.setAttribute('aria-expanded', String(!candleArea.hidden));
            resize();
        };
        candleButton.addEventListener('click', () => {
            window[api('applyRankTurnoverCandleOpen')](candleArea.hidden);
            if (!window.rankCandleSyncing && typeof saveAppData === 'function') saveAppData();
        });
        function zoom(factor,anchor=.5){if(!dates.length)return;const n=Math.min(dates.length,count??dates.length);count=Math.min(dates.length,Math.max(Math.min(10,dates.length),Math.round(n*factor)));start=Math.max(0,Math.min(dates.length-count,Math.round(start+anchor*(n-count))));hover=null;tip.hidden=true;draw();}
        into.addEventListener('click',()=>zoom(.5));out.addEventListener('click',()=>zoom(2));slider.addEventListener('input',()=>{start=Number(slider.value);draw();});
        [canvas,candle].forEach(c=>{
            c.addEventListener('wheel',event=>{if(!geometry?.visible.length||drag||!event.deltaY)return;const px=event.clientX-c.getBoundingClientRect().left;if(px<geometry.left||px>geometry.right)return;event.preventDefault();zoom(event.deltaY<0?.8:1.25,(px-geometry.left)/(geometry.right-geometry.left));},{passive:false});
            const offset=event=>Math.max(geometry.left,Math.min(geometry.right,event.clientX-c.getBoundingClientRect().left));
            c.addEventListener('pointerdown',event=>{
                if(event.button!==0 || drag || !geometry?.visible.length)return;
                const rect=c.getBoundingClientRect(), px=event.clientX-rect.left, py=event.clientY-rect.top;
                const top=c===canvas?geometry.top:16, bottom=c===canvas?geometry.bottom:c.clientHeight-28;
                if(px<geometry.left||px>geometry.right||py<top||py>bottom)return;
                drag={surface:c,id:event.pointerId,startX:offset(event),endX:offset(event),start,count:geometry.visible.length};
                hover=null;tip.hidden=true;c.setPointerCapture(event.pointerId);draw();
            });
            c.addEventListener('pointermove',event=>{if(drag?.surface===c&&drag.id===event.pointerId){drag.endX=offset(event);draw();}});
            c.addEventListener('pointerup',event=>{
                if(drag?.surface!==c||drag.id!==event.pointerId)return;
                const previous=drag;previous.endX=offset(event);drag=null;
                if(c.hasPointerCapture(event.pointerId))c.releasePointerCapture(event.pointerId);
                if(Math.abs(previous.endX-previous.startX)>10){
                    if(previous.endX<previous.startX){start=0;count=null;}
                    window.RankChartAxis.selectViewport(axisId,(previous.startX-geometry.left)/(geometry.right-geometry.left),(previous.endX-geometry.left)/(geometry.right-geometry.left));
                }
                draw();if(refreshPending)window[api('refreshRankTurnoverChart')]();
            });
            const cancel=()=>{if(drag?.surface===c){drag=null;draw();if(refreshPending)window[api('refreshRankTurnoverChart')]();}};
            c.addEventListener('pointercancel',cancel);c.addEventListener('lostpointercapture',cancel);
        });
        [canvas,candle].forEach(c=>{
            c.addEventListener('mousemove',event=>{if(drag || !geometry?.visible.length)return;candlePointerY=c===candle?event.clientY-candle.getBoundingClientRect().top:null;const px=event.clientX-c.getBoundingClientRect().left;if(px<geometry.left||px>geometry.right)return;hover=geometry.visible.reduce((a,b)=>Math.abs(geometry.x(a)-px)<Math.abs(geometry.x(b)-px)?a:b);draw();});c.addEventListener('mouseleave',()=>{hover=null;candlePointerY=null;tip.hidden=true;draw();});});
        // 높이: 쏠림율 카드에서 캔들 영역을 뺀 높이(예전에는 단독 ADR 카드가 계산해 둔 값을 읽었다, 2026-11-21).
        function resize(){const referenceCandles=anchor.querySelector('.concentration-candle-area');const size=anchor.getBoundingClientRect().height-(referenceCandles && !referenceCandles.hidden?referenceCandles.getBoundingClientRect().height:0);const base=size>0?size:450;panel.style.height=`${base+(candleArea.hidden?0:280)}px`;draw();}
        let resizeFrame = 0;
        function scheduleResize() {
            if (resizeFrame) return;
            resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); });
        }
        new ResizeObserver(scheduleResize).observe(anchor);new ResizeObserver(scheduleResize).observe(canvas.parentElement);resize();if(!window.rankManagedChartRefresh)window[api('refreshRankTurnoverChart')]();
    }
    const mount = () => { if(window.rankIndependentClient)initialize();else initialize('combined'); };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
