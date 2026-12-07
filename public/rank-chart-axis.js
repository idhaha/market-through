(() => {
    // 한국 시각 날짜 · 분 문자열(2026-11-22): 카드가 그릴 때마다 봉마다 new Date().toISOString()을 불러, 과거 구간(1만 5천 봉 × 카드 8개)에서
    // 브라우저가 30초 넘게 멈췄다(오라클 측정: 3번 경우 화면 처리 95%). 날 문자열은 날마다 한 번만 만들고 시 · 분은 계산으로 붙인다.
    const kstDayCache=new Map(),PAD=Array.from({length:60},(_,i)=>String(i).padStart(2,'0'));
    function kstDay(t){const day=Math.floor((t+32400000)/86400000);let s=kstDayCache.get(day);if(s===undefined){s=new Date(day*86400000).toISOString().slice(0,10);if(kstDayCache.size>20000)kstDayCache.clear();kstDayCache.set(day,s);}return s;}
    function kstMinute(t){const ms=t+32400000,minute=Math.floor((ms-Math.floor(ms/86400000)*86400000)/60000);return kstDay(t)+' '+PAD[Math.floor(minute/60)]+':'+PAD[minute%60];}
    const kstEpochDay=new Map();
    // 'YYYY-MM-DD HH:MM'(한국 시각) → 분 단위 시각. 날짜 부분은 한 번만 계산한다.
    function kstEpochMinutes(s){const day=s.slice(0,10);let base=kstEpochDay.get(day);if(base===undefined){base=Date.parse(day+'T00:00:00+09:00')/60000;if(kstEpochDay.size>20000)kstEpochDay.clear();kstEpochDay.set(day,base);}return base+(Number(s.slice(11,13))||0)*60+(Number(s.slice(14,16))||0);}
    // 카드가 넘기는 글자 시각('YYYYMMDDHHMMSS' 등)의 분 단위 값은 한 번만 계산한다(2026-11-23). 쏠림율 카드는 봉 위치를 잡을 때마다
    // 1만 5천 개 글자를 날짜 글자로 바꾸고 다시 분으로 바꿔, 공용 축 다시 그리기에서 이 계산만 0.7초 넘게 걸렸다.
    const valueMinuteCache=new Map();
    function valueMinutes(value){let m=valueMinuteCache.get(value);if(m===undefined){m=kstEpochMinutes(dateParts(value).slice(0,16));if(valueMinuteCache.size>300000)valueMinuteCache.clear();valueMinuteCache.set(value,m);}return m;}
    function dateParts(value) {
        if (typeof value === 'number') return Number.isFinite(value) ? kstMinute(value) : new Date(value + 9 * 3600000).toISOString().slice(0,16).replace('T',' ');
        const raw=String(value);
        return /^\d{8}/.test(raw) ? `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)} ${raw.slice(8,10)||'00'}:${raw.slice(10,12)||'00'}` : raw;
    }
    function ticks(context, values, getDate, x, left, right, mode) {
        if(mode==='minute')return minuteTicks(context,values,getDate,left,right);
        const daily=dailyDomain();
        if(mode==='day' && daily){
            // Select dates once from the shared domain, independently of each card's axis gutters.
            const indices=[...new Set(Array.from({length:5},(_,i)=>Math.round(i*(daily.days.length-1)/4)))];
            let previousRight=-Infinity;
            return indices.flatMap(index=>{
                const label=daily.days[index].slice(5,10).replace('-','/'),width=context.measureText(label).width;
                const labelX=Math.max(left+width/2,Math.min(right-width/2,left+index/Math.max(1,daily.days.length-1)*(right-left)));
                if(width>right-left || labelX-width/2<previousRight+16)return [];
                previousRight=labelX+width/2;return [{label,labelX}];
            });
        }
        if (!values.length || right<=left) return [];
        const dates=values.map(value=>dateParts(getDate(value)));
        const multipleDays=mode==='minute' && dates[0].slice(0,10)!==dates.at(-1).slice(0,10);
        const result=[];let previousRight=-Infinity,previousLabel='';
        values.forEach((value,i)=>{
            const date=dates[i],label=mode==='minute'?`${multipleDays?date.slice(5,10).replace('-','/')+' ':''}${date.slice(11,16)}`:date.slice(5,10).replace('-','/');
            const width=context.measureText(label).width;
            if(width>right-left || label===previousLabel)return;
            const labelX=Math.max(left+width/2,Math.min(right-width/2,x(value,i)));
            if(labelX-width/2<previousRight+16)return;
            result.push({label,labelX});previousRight=labelX+width/2;previousLabel=label;
        });
        return result;
    }
    function todayRange(values,getDate) {
        const day=sessionDay();
        const start=values.findIndex(v=>dateParts(getDate(v)).slice(0,10)===day);
        return start<0?{start:values.length,count:0}:{start,count:values.slice(start).filter(v=>dateParts(getDate(v)).slice(0,10)===day).length};
    }
    function limitToday(values,getDate,start,count) {
        const day=todayRange(values,getDate),size=Math.min(count ?? values.length,day.count);
        return {start:Math.max(day.start,Math.min(start,day.start+day.count-size)),count:size};
    }
    const minuteCharts=new Map();
    const viewports=new Map();
    let viewportSource=null,viewportBefore=null;
    // The day+night market supply (test) cards show connected day+night futures: their minute axis spans the night session.
    const testCards=['testMarketSupply','testMarketSupplySecondary'];
    const overnightChart=()=>testCards.map(id=>minuteCharts.get(id)).filter(c=>c?.mode==='minute' && c.first).sort((a,b)=>a.first.localeCompare(b.first))[0];
    const viewportPanels={testMarketSupply:'rankTestMarketSupplyChartPanel',testMarketSupplySecondary:'rankTestMarketSupplySecondaryChartPanel',combinedSupply:'rankCombinedSupplyChartPanel',futuresSupply:'rankFuturesSupplyChartPanel',combinedTurnover:'rankCombinedTurnoverChartPanel',combinedConcentration:'combinedConcentrationChartPanel',concentration:'concentrationChartPanel',supply:'rankSupplyChartPanel',breadth:'rankBreadthChartPanel',turnover:'rankTurnoverChartPanel',volatility:'rankVolatilityChartPanel',sentiment:'rankSentimentChartPanel',strength:'rankStrengthChartPanel'};
    const hoverCharts=new Map();
    function hoverKey(value,mode) { return value==null?null:dateParts(value).slice(0,mode==='minute'?16:10); }
    function registerHover(id,getMode,getValue,apply) { hoverCharts.set(id,{getMode,getValue,apply}); }
    function synchronizeHover(id,clear=false) {
        const source=hoverCharts.get(id);if(!source)return;
        const mode=source.getMode(),key=clear?null:hoverKey(source.getValue(),mode);
        for(const [peerId,peer] of hoverCharts)if(peerId!==id)peer.apply(peer.getMode()===mode?key:null);
    }
    function matchesHover(value,key,mode) { return key!=null && hoverKey(value,mode)===key; }
    function synchronizeViewport(id) {
        const chart=minuteCharts.get(id);
        if(!chart?.dates.length || !chart.count)return;
        const first=chart.dates[chart.start],last=chart.dates[chart.start+chart.count-1];
        if(!first || !last)return;
        viewports.set(chart.mode,{first,last});notifyCharts();
    }
    function viewportRange(chart,start,count) {
        const viewport=viewports.get(chart.mode);
        if(viewport && viewportSource!==chart.id){
            const first=chart.dates.findIndex(d=>d>=viewport.first);
            start=first<0?chart.dates.length:first;
            count=chart.dates.slice(start).filter(d=>d<=viewport.last).length;
        }
        chart.start=start;chart.count=Math.min(count??chart.dates.length,chart.dates.length-start);
        return {start,count};
    }
    let historyMode=false, sharedCutoff='',redrawQueued=false,historyBusy=false,historyEpoch=0;
    let windowEnd='',windowFirstDay='',windowLive=false; // 과거 분봉 구간 보기(아래 showWindow), windowLive: 최신 봉까지 포함한 구간
    const seekedWindows=new Map();
    let dailyHistory=false,dailyCutoff='',rangeRevision=0;
    const historyLoaders=new Map();
    let historyButtonsQueued=false;
    function scheduleHistoryButtons(){
        if(typeof document==='undefined' || historyButtonsQueued)return;
        historyButtonsQueued=true;queueMicrotask(()=>{
            historyButtonsQueued=false;
            for(const [id,chart] of minuteCharts){
                const loader=historyLoaders.get(id);if(!loader?.state)continue;
                const panel=document.getElementById(viewportPanels[id]);if(!panel)continue;
                const button=panel.querySelector('#concentrationMore,[data-action="more"],[data-adr-more],[data-more],[data-breadth-more],[data-risk-more]');
                if(!button)continue;
                const available=[...minuteCharts].some(([peerId,peer])=>peer.mode===chart.mode && historyLoaders.get(peerId)?.state?.().hasMore);
                button.disabled=historyBusy || !available;
            }
        });
    }
    // 모든 카드 다시 그리기는 0.2초에 한 번까지(2026-11-22). 과거 구간에서 쪽이 들어올 때마다 카드 8개를 다시 그려
    // 30초에 251번(카드 그리기 2,800번) 그렸고 브라우저가 내내 멈춰 있었다. 처음 한 번은 바로, 이어지는 요청은 모아서 그린다.
    // 사용자가 방금 조작했으면(확대 · 끌기 · 슬라이더 · 휠 · 단추) 기다리지 않고 바로 그린다. 묶는 것은 자료가 들어와 다시 그릴 때뿐이다.
    let lastNotify=0,lastInput=0;
    if(typeof window.addEventListener==='function')for(const type of ['pointerdown','pointermove','pointerup','wheel','keydown','input','click'])window.addEventListener(type,()=>{lastInput=Date.now();},{capture:true,passive:true});
    // 직전 전체 그리기가 80ms를 넘으면 간격을 그 4배로(2026-11-24, 최대 1초). 과거 분봉 구간(카드마다 2만여 봉)에서 한 번에 약 0.1초씩
    // 걸려 0.2초마다 다시 그리니 브라우저가 바쁜 시간의 70%가 이것이었고(오라클 측정 13초 중 5.3초), 그동안 하루씩 이어 받는
    // 시장 거래대금 · 시장 수급 쪽 처리도 밀렸다. 사용자 조작 직후는 지금처럼 바로 그린다.
    let lastDrawMs=0;
    function notifyCharts() {
        if(redrawQueued)return;redrawQueued=true;
        const run=()=>{redrawQueued=false;lastNotify=Date.now();const began=typeof performance!=='undefined'?performance.now():Date.now();for(const chart of minuteCharts.values())chart.draw();lastDrawMs=(typeof performance!=='undefined'?performance.now():Date.now())-began;catchUpVisibleHistory();};
        // 그리기가 가벼우면(80ms 이하, 당일 화면 등) 예전처럼 0.2초, 무거울 때만 늘린다.
        const wait=(lastDrawMs>80?Math.min(1000,lastDrawMs*4):200)-(Date.now()-lastNotify);
        // 브라우저 밖(단위 시험의 vm)에는 타이머가 없으니 예전처럼 바로 그린다.
        if(wait<=0 || Date.now()-lastInput<1000 || typeof document==='undefined' || typeof setTimeout!=='function')queueMicrotask(run);else setTimeout(run,wait);
    }
    const visibleHistoryAttempts=new Map(),visibleHistoryRunning=new Set();
    let visibleHistoryQueued=false;
    function scheduleVisibleHistory(){
        if(visibleHistoryQueued)return;visibleHistoryQueued=true;
        queueMicrotask(()=>{visibleHistoryQueued=false;catchUpVisibleHistory();});
    }
    function catchUpVisibleHistory(){
        if(historyBusy)return;
        const range=minuteDomain();
        for(const [id,chart] of minuteCharts){
            const loader=historyLoaders.get(id);
            if(chart.mode!=='minute' || !loader?.state || loader.busy() || visibleHistoryRunning.has(id))continue;
            const state=loader.state(),first=state.coverageFirst ?? chart.first;
            if(!state.hasMore || first && first<=range.first)continue;
            const key=`${state.identity}:${range.first}:${first}:${state.cursor}`;
            if(visibleHistoryAttempts.get(id)===key)continue;
            visibleHistoryAttempts.set(id,key);visibleHistoryRunning.add(id);
            // A peer's price history may expand the axis before this card has
            // loaded matching source rows. Reuse the existing history loader.
            void restoreHistoryRange(id,range).finally(()=>{visibleHistoryRunning.delete(id);});
        }
    }
    function showHistory(){if(historyBusy)return;historyMode=true;todayPinned=false;for(const chart of minuteCharts.values())chart.applied=undefined;notifyCharts();}
    function resetHistoryWork(){
        historyEpoch++;historyBusy=false;pendingHistoryTargets.clear();
        if(typeof document!=='undefined')document.querySelectorAll('#tab_rank .rank-history-notice,#tab_rank .rank-selection-history-notice').forEach(notice=>notice.remove());
        scheduleHistoryButtons();
    }
    // The day 당일 shows: today once its session started (08:00), otherwise the last open day (weekend, holiday,
    // before 08:00). A closure the calendar does not know is covered by never going past the latest minute data.
    const openDay=date=>![0,6].includes(new Date(date+'T00:00:00Z').getUTCDay()) && (window.TradingRefresh?.state?.days || {})[date]!==false;
    function previousOpenDay(day){let t=Date.parse(day+'T00:00:00Z');for(let i=0;i<14;i++){t-=86400000;const d=new Date(t).toISOString().slice(0,10);if(openDay(d))return d;}return day;}
    function sessionDay(){
        const kst=new Date(Date.now()+9*3600000);
        let day=kst.toISOString().slice(0,10);
        if(!openDay(day) || kst.getUTCHours()*60+kst.getUTCMinutes()<480)day=previousOpenDay(day);
        const latest=[...minuteCharts.values()].filter(c=>c.mode==='minute' && c.last).map(c=>c.last.slice(0,10)).sort().at(-1);
        return latest && latest<day ? latest : day;
    }
    // Start of 당일 on a day/night card: the night session (from 18:00 of the previous open day) belongs to the
    // session day, so its first minute starts the view; without night rows the view starts at 08:00.
    // The card's first loaded minute is not used: after 더 불러오기 it lies days earlier.
    // Used only after 당일 (todayPinned): before that the card loads just the current session, so its first minute is it.
    let todayPinned=false;
    function overnightStart(chart){
        if(!todayPinned)return chart.first;
        const day=sessionDay(),night=previousOpenDay(day)+' 18:00',first=(chart.dates || []).find(date=>date>=night);
        return first && first<day+' 08:00' ? first : day+' 08:00';
    }
    function showToday(){resetHistoryWork();windowEnd='';windowFirstDay='';windowLive=false;leaveWindow();viewports.delete('minute');historyMode=false;todayPinned=true;sharedCutoff=sessionDay()+' 08:00';rangeRevision++;for(const chart of minuteCharts.values())chart.applied=undefined;notifyCharts();}
    const cardNames={testMarketSupply:'시장 수급',testMarketSupplySecondary:'시장 수급(둘째)',combinedSupply:'종목수급',futuresSupply:'종목 선물 수급',combinedTurnover:'시장 거래대금',turnover:'시장 거래대금',combinedConcentration:'쏠림율',concentration:'쏠림율',supply:'종목수급',breadth:'ADR · 신고신저',volatility:'변동성',sentiment:'심리',strength:'체결강도'};
    const refreshOrder=['concentration','combinedConcentration','supply','breadth','turnover','sentiment','volatility','combinedTurnover','combinedSupply','futuresSupply','testMarketSupply','testMarketSupplySecondary','strength'];
    const refreshMethods={testMarketSupply:'refreshRankTestMarketSupplyChart',testMarketSupplySecondary:'refreshRankTestMarketSupplySecondaryChart',combinedSupply:'refreshRankCombinedSupplyChart',futuresSupply:'refreshRankFuturesSupplyChart',combinedTurnover:'refreshRankCombinedTurnoverChart',combinedConcentration:'refreshConcentrationChart',concentration:'refreshConcentrationChart',supply:'refreshRankSupplyChart',breadth:'refreshRankBreadthChart',turnover:'refreshRankTurnoverChart',sentiment:'refreshRankSentimentChart',volatility:'refreshRankVolatilityChart',strength:'refreshRankStrengthChart'};
    const closeReads=new Map();
    function refreshCharts({skipConcentration=false,mode=null,automatic=false}={}) {
        window.rankChartRefreshStarted=true;
        const pending=[];
        for(const id of refreshOrder){
            // After a close, read each card once more (past the server's write grace) so a screen
            // left open picks up the final minutes; the chart cache refetches only if its copy predates the close.
            if(automatic && window.TradingRefresh && !window.TradingRefresh.allows(id)){
                const closedAt=window.TradingRefresh.closedAt?.(id);
                if(closedAt==null || Date.now()<closedAt+2*60000 || closeReads.get(id)===closedAt)continue;
                closeReads.set(id,closedAt);
            }
            if(id==='concentration' && minuteCharts.has('combinedConcentration') || id==='combinedConcentration' && !minuteCharts.has('combinedConcentration'))continue;
            if(mode && minuteCharts.get(id)?.mode!==mode)continue;
            // 과거 분봉 구간을 보는 동안에는 분봉 카드를 자동 갱신하지 않는다(구간 밖의 오늘 자료라 화면이 바뀌지 않고 조회만 늘어난다).
            if(automatic && windowEnd && minuteCharts.get(id)?.mode==='minute')continue;
            // 더 불러오기가 도는 동안에는 분봉 카드 자동 갱신을 건너뛴다(2026-11-24). 장중엔 30초 갱신이 카드를 바쁘게 해 과거 조회가
            // 그 갱신이 끝나기를 기다렸고(최대 20초, 넘으면 "조회 대기 시간 초과" 실패), 서버 · 증권사 호출도 겹쳐 느렸다. 끝나면 다음 갱신이 받는다.
            if(automatic && historyBusy && minuteCharts.get(id)?.mode==='minute')continue;
            if(skipConcentration && id==='concentration')continue;
            try {const result=window[refreshMethods[id]]?.();pending.push(Promise.resolve(result));}
            catch(error){pending.push(Promise.reject(error));}
        }
        return Promise.allSettled(pending);
    }
    const pendingHistoryTargets=new Map();
    function registerHistoryLoader(id,load,busy=()=>false,state){historyLoaders.set(id,{load,busy,state});}
    // Each server provider enforces its own TR limits. A slow card must not
    // serialize other cards that only need their saved history.
    async function historyPeers(participants,mode,work){
        await Promise.all(participants.map(([id])=>work(id)));
    }
    const selectionRestores=new Map();
    async function restoreHistoryRange(id,range){
        if(!range?.first)return;
        const token={},loader=historyLoaders.get(id);if(!loader?.state)return;
        selectionRestores.set(id,token);
        const chart=minuteCharts.get(id),mode=chart?.mode,identity=loader.state().identity;
        // 당일 · 구간 보기 · 주기 전환(resetHistoryWork)이 있으면 진행 중이던 채우기를 멈춘다(2026-11-21: 당일을 누른 뒤에도 앞선 구간 채우기가 이어져 옛 구간 분봉이 뒤늦게 떴다).
        const epoch=historyEpoch;
        const current=()=>selectionRestores.get(id)===token && historyEpoch===epoch && minuteCharts.get(id)?.mode===mode && loader.state().identity===identity;
        const ready=async()=>{const until=Date.now()+20000;while(loader.busy() && current() && Date.now()<until)await new Promise(r=>setTimeout(r,50));if(!current())throw new Error('cancelled');if(loader.busy())throw new Error('조회 대기 시간 초과');};
        try{
            await ready();let pages=0;
            // 날짜 커서 카드: 오늘부터 하루씩 거슬러 오지 않고 구간 끝 날짜로 바로 간다.
            // seek는 그 카드의 분봉을 비우고 구간 끝 날짜부터 다시 받게 한다(구간마다 한 번).
            const seekDay=windowEnd && windowEnd.slice(0,10),state0=loader.state();
            if(seekDay && state0.seek && seekedWindows.get(id)!==windowEnd){
                seekedWindows.set(id,windowEnd);await state0.seek(seekDay.replaceAll('-',''));await ready();
            }
            while(current()){
                const state=loader.state(),first=state.coverageFirst ?? minuteCharts.get(id)?.first;
                if(state.error)throw new Error(state.error);
                if(first && first<=range.first || !state.hasMore)break;
                if(++pages>80)throw new Error('과거 조회 페이지 한도 도달');
                const previous=`${first}:${state.cursor}:${state.progress}`;
                await loader.load();await ready();
                const next=loader.state(),after=next.coverageFirst ?? minuteCharts.get(id)?.first;
                if(next.hasMore && previous===`${after}:${next.cursor}:${next.progress}`)throw new Error('과거 조회가 진행되지 않았습니다.');
            }
            if(!current())return;
            await loader.state().ensureRange?.(range.first);await ready();
            if(loader.state().error)throw new Error(loader.state().error);
            // 채우기가 끝나면 앞서 실패했던 안내를 지운다(2026-11-21: 나중에 다 받아도 옛 실패 문구가 남아 있었다).
            if(typeof document!=='undefined')document.getElementById(viewportPanels[id])?.querySelector('.rank-selection-history-notice')?.remove();
        }catch(error){
            if(!current())return;
            if(typeof document!=='undefined'){
                const panel=document.getElementById(viewportPanels[id]);if(panel){
                    let notice=panel.querySelector('.rank-selection-history-notice');
                    if(!notice){notice=document.createElement('p');notice.className='rank-selection-history-notice';notice.setAttribute('role','status');panel.append(notice);}
                    notice.textContent='선택 변경 후 과거 자료 조회 실패: '+error.message;
                }
            }
            return {error:error.message};
        }
    }
    async function requestHistory(mode='minute') {
        if(historyBusy)return;
        const epoch=historyEpoch;
        const metrics={mode,startedAt:Date.now(),cards:{}};
        const timed=async(id,kind,work)=>{
            const card=metrics.cards[id] ||= {pages:0,loadMs:0,rangeMs:0};
            const started=Date.now();if(kind==='loadMs')card.pages++;
            try{return await work();}finally{card[kind]+=Date.now()-started;}
        };
        let before=mode==='day'?dailyCutoff:sharedCutoff;
        if(mode==='minute')todayPinned=false;
        historyBusy=true;scheduleHistoryButtons();
        const participants=[...minuteCharts.entries()].filter(([id,c])=>c.mode===mode && historyLoaders.has(id)).sort(([a],[b])=>(refreshOrder.indexOf(a)<0?99:refreshOrder.indexOf(a))-(refreshOrder.indexOf(b)<0?99:refreshOrder.indexOf(b)));
        const failures=[], exhausted=[], noMore=[];
        // 실패 이유를 카드별로 남겨 안내 문구와 rankHistoryMetrics.errors에 보인다(2026-11-24: 장중 "일부 차트 조회 실패"가 떴는데 어느 카드가 왜 실패했는지 알 수 없었다).
        const errors={},fail=(id,error)=>{failures.push(id);errors[id] ||= String(error?.message || error || '실패');};
        metrics.errors=errors;
        const coordinated=participants.some(([id])=>historyLoaders.get(id).state);
        const originalViewport=viewports.get(mode);
        const initialDomain=mode==='day'?dailyDomain():minuteDomain();
        if(coordinated && initialDomain){
            before=before || initialDomain.first;
            viewports.set(mode,{first:initialDomain.first,last:initialDomain.last});
        }
        const hadVisibleData=participants.some(([id])=>minuteCharts.get(id)?.dates.some(date=>!initialDomain || date>=initialDomain.first && date<=initialDomain.last));
        let target=pendingHistoryTargets.get(mode), cancelled=false,showAvailable=false;
        // 앞선 더 불러오기가 일부 실패했어도 받은 자료로 그 날까지 이미 넓혀 보였다면(showAvailable), 다음 누름은 같은 날을 다시
        // 목표로 삼지 않고 더 과거로 간다. 실패했던 카드는 그 과정에서 함께 채운다. 예전엔 실패 카드만 채우고 기간은 그대로라
        // "공통으로 표시할 더 이전 자료가 없어 기존 표시 기간을 유지합니다."가 떠 더 불러오기가 안 되는 것처럼 보였다(2026-11-24 19:50 오라클).
        if(target && before && target>=before){target=undefined;pendingHistoryTargets.delete(mode);}
        const ensureReady=async loader=>{
            const deadline=Date.now()+20000;
            while(loader.busy() && epoch===historyEpoch && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
            if(epoch!==historyEpoch){cancelled=true;throw new Error('조회 주기 변경');}
            if(loader.busy())throw new Error('조회 대기 시간 초과');
        };
        const coverageFirst=id=>historyLoaders.get(id)?.state?.().coverageFirst ?? minuteCharts.get(id)?.first;
        const step=async id=>{
            const loader=historyLoaders.get(id);await ensureReady(loader);
            if(minuteCharts.get(id)?.mode!==mode){cancelled=true;throw new Error('조회 주기 변경');}
            const old=coverageFirst(id), cursor=loader.state?.().cursor,progress=loader.state?.().progress;
            await timed(id,'loadMs',()=>loader.load());await ensureReady(loader);
            if(minuteCharts.get(id)?.mode!==mode){cancelled=true;throw new Error('조회 주기 변경');}
            const state=loader.state?.();
            if(state?.error)throw new Error(state.error);
            if(coverageFirst(id)===old && state?.hasMore && state.cursor===cursor && state.progress===progress)throw new Error('과거 조회가 진행되지 않았습니다.');
        };
        try {
            if(coordinated){
                if(mode!=='minute')await historyPeers(participants,mode,async id=>{try{await ensureReady(historyLoaders.get(id));}catch(error){fail(id,error);}});
                // One leading page establishes a fixed target; peers catch up to it.
                if(!target && (!failures.length || mode==='minute')){
                    const leaders=[...participants].sort(([a],[b])=>(coverageFirst(a) || '').localeCompare(coverageFirst(b) || ''));
                    if(mode==='minute'){
                        // Start each card's first page together. Previously the
                        // first (often concentration) card blocked every peer.
                        await historyPeers(participants,mode,async id=>{
                            try{
                                const firstBeforeReady=coverageFirst(id);
                                await ensureReady(historyLoaders.get(id));
                                if(!historyLoaders.get(id).state?.().hasMore || coverageFirst(id)<firstBeforeReady && coverageFirst(id)<before)return;
                                await step(id);
                            }catch(error){fail(id,error);}
                        });
                        target=leaders.filter(([id])=>!failures.includes(id)).map(([id])=>coverageFirst(id)).find(first=>first && first<before);
                    }
                    for(const [id] of target?[]:leaders){
                        const loader=historyLoaders.get(id);if(failures.includes(id) || !loader.state?.().hasMore)continue;
                        try{
                            let pages=0;
                            while(loader.state().hasMore && (!target || target>=before)){
                                if(++pages>80)throw new Error('과거 조회 페이지 한도 도달');
                                await step(id);target=coverageFirst(id);
                            }
                        }catch(error){fail(id,error);if(cancelled || mode!=='minute')break;continue;}
                        if(target && target<before)break;
                    }
                    if(!target)target=before || participants.map(([id])=>minuteCharts.get(id)?.first).filter(Boolean).sort()[0];
                }
                if(target && (!failures.length || mode==='minute')){
                    await historyPeers(participants,mode,async id=>{
                        if(cancelled || failures.includes(id))return;
                        const loader=historyLoaders.get(id);let pages=0;
                        try{
                            while(!coverageFirst(id) || coverageFirst(id)>target){
                                if(!loader.state?.().hasMore){noMore.push(id);break;}
                                if(++pages>80)throw new Error('과거 조회 페이지 한도 도달');
                                await step(id);
                            }
                        }catch(error){fail(id,error);}
                    });
                }
                if(target && (!failures.length || mode==='minute')){
                    await historyPeers(participants,mode,async id=>{
                        if(cancelled || failures.includes(id))return;
                        const loader=historyLoaders.get(id),ensure=loader.state?.().ensureRange;
                        if(ensure)try{await ensureReady(loader);await timed(id,'rangeMs',()=>ensure(target));await ensureReady(loader);if(loader.state?.().error)throw new Error(loader.state().error);}catch(error){fail(id,error);}
                    });
                }
                // 원천 자료 끝(2026-11-26): 더 받을 쪽이 없다고 바로 '결측'으로 치지 않는다. 구간 캔들(ensureRange)까지 받은 뒤에도
                // 그 카드의 첫 자료가 목표 날짜보다 늦을 때만 끝난 것으로 본다. 예전엔 쪽 없이 구간으로 받는 카드(ADR · 지수 선물)까지
                // 끝난 것으로 쳐 "일부 차트는 원천 과거 자료가 끝나…"가 모든 카드에 일곱 번 붙었다(오라클 측정 4 · 9).
                for(const id of noMore){const first=historyLoaders.get(id)?.state?.().coverageFirst || minuteCharts.get(id)?.first;if(!failures.includes(id) && first && target && first>target)exhausted.push(id);}
                if(failures.length && target && !cancelled)pendingHistoryTargets.set(mode,target);
                else pendingHistoryTargets.delete(mode);
            }else for(const [id] of participants){
                const loader=historyLoaders.get(id),deadline=Date.now()+20000;
                try {
                    while(loader.busy() && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
                    if(epoch!==historyEpoch){cancelled=true;throw new Error('조회 주기 변경');}
            if(loader.busy())throw new Error('조회 대기 시간 초과');
                    await loader.load();
                } catch(error){fail(id,error);}
            }
        } finally {
            metrics.totalMs=Date.now()-metrics.startedAt;
            metrics.cancelled=epoch!==historyEpoch || cancelled;
            metrics.failures=[...new Set(failures)];metrics.exhausted=[...new Set(exhausted)];
            window.rankHistoryMetrics=metrics;
            if(epoch!==historyEpoch)return {advanced:false,failures:[],cancelled:true};
            historyBusy=false;
            // A failed comparison source must not hide minute history already
            // fetched by other cards, even when today's view contains data.
            if(coordinated && failures.length && (mode==='minute' || !hadVisibleData) && !cancelled){
                const available=participants.filter(([id])=>!failures.includes(id)).map(([id])=>minuteCharts.get(id)?.first).filter(Boolean).sort();
                if(available.length){
                    if(!target || before && target>=before)target=available[0];
                    showAvailable=!!target && (!before || target<before);
                }
            }
            const starts=[...minuteCharts.values()].filter(c=>c.mode===mode && c.first).map(c=>c.first).sort();
            const candidate=coordinated ? (failures.length && !showAvailable || cancelled ? before : target) : starts.at(-1);
            if(mode==='day') {
                dailyHistory=true;
                if(candidate && (!before || candidate<before))dailyCutoff=candidate;
                else if(before)dailyCutoff=before;
            } else {
                historyMode=true;
                if(candidate && (!before || candidate<before))sharedCutoff=candidate;
                else if(before)sharedCutoff=before;
            }
            rangeRevision++;
            if(coordinated && (failures.length || cancelled) && !showAvailable){
                if(originalViewport)viewports.set(mode,originalViewport);
                else if(initialDomain)viewports.set(mode,{first:initialDomain.first,last:initialDomain.last});
            }else viewports.delete(mode);
            for(const chart of minuteCharts.values())chart.applied=undefined;
            notifyCharts();scheduleHistoryButtons();
        }
        const after=mode==='day'?dailyCutoff:sharedCutoff;
        const advanced=Boolean(after && (!before || after<before));
        const panelIds=viewportPanels;
        if(typeof document!=='undefined')for(const [id] of participants){
            const panel=document.getElementById(panelIds[id]);if(!panel)continue;
            let notice=panel.querySelector('.rank-history-notice');
            if(!notice){notice=document.createElement('p');notice.className='rank-history-notice';notice.setAttribute('role','status');panel.append(notice);}
            const failed=[...new Set(failures)].map(f=>`${cardNames[f] || f}: ${errors[f] || '실패'}`).join(', ');
            const ended=[...new Set(exhausted)].map(f=>cardNames[f] || f).join(', ');
            // 원천 자료가 끝난 안내는 그 카드에만, 카드 이름과 함께 붙인다(2026-11-26).
            const onlyEnded=!showAvailable && !(advanced && !exhausted.length) && !failures.length && exhausted.length;
            if(onlyEnded && !exhausted.includes(id)){notice.textContent='';notice.hidden=true;continue;}
            notice.textContent=showAvailable?`일부 차트 조회 실패(${failed}) · 확보한 과거 자료를 표시합니다.`:advanced && !exhausted.length?'':failures.length?`일부 차트의 과거 조회가 완료되지 않아(${failed}) 기존 표시 기간을 유지합니다.`:exhausted.length?`${ended}: 원천 과거 자료가 끝나 해당 구간을 결측으로 표시합니다.`:'공통으로 표시할 더 이전 자료가 없어 기존 표시 기간을 유지합니다.';
            notice.hidden=advanced && !failures.length && !exhausted.length;
        }
        return {advanced,failures,exhausted,target,partial:showAvailable,metrics};
    }
    function sharedRange(id,values,getDate,mode,start,count,draw,initialRangeReady=true) {
        if(mode==='minute')scheduleVisibleHistory();
        scheduleHistoryButtons();
        const previous=minuteCharts.get(id);
        if(mode==='minute' && previous && previous.mode!=='minute')historyMode=false;
        const length=mode==='day'?10:16;
        const first=values.length?dateParts(getDate(values[0])).slice(0,length):'';
        const last=values.length?dateParts(getDate(values.at(-1))).slice(0,length):'';
        // Snapshot the old shared domain before registering the incoming tail.
        // Only a view already touching its right edge follows; past views stay fixed.
        const following=!historyBusy && !viewportSource && previous?.mode===mode && last>previous.last && viewports.has(mode)
            ? sliderRange(mode) : null;
        const atLatest=following && viewports.get(mode).last>=following.domain.last;
        // 봉 날짜 글자 목록은 자료가 그대로면 다시 만들지 않는다(2026-11-22). 카드는 그릴 때마다 여기를 거치는데, 과거 구간
        // (1만 5천 봉)에서 카드마다 봉 날짜를 두 번씩 새로 만들어 공용 축 다시 그리기(0.2초마다 카드 전체)가 오라클에서 4초 가까이 걸렸다.
        // 같은 자료인지는 봉 수와 처음 · 1/4 · 가운데 · 3/4 · 끝 봉의 시각으로 본다(카드 자료는 시각순).
        const n=values.length,dataKey=n?`${mode}:${n}:${[0,n>>2,n>>1,(n*3)>>2,n-1].map(i=>getDate(values[i])).join('|')}`:`${mode}:0`;
        let dates,days;
        if(previous && previous.dataKey===dataKey && previous.mode===mode){dates=previous.dates;days=previous.days;}
        else{
            dates=new Array(n);days=[];const seen=new Set();
            for(let i=0;i<n;i++){const full=dateParts(getDate(values[i])),day=full.slice(0,10);dates[i]=full.slice(0,length);if(!seen.has(day)){seen.add(day);days.push(day);}}
            days.sort();
        }
        const signature=`${mode}:${first}:${last}:${days.join(',')}:${initialRangeReady}`;
        const chart={id,dataKey,dates,signature,mode,first,last,days,draw,initialRangeReady,applied:previous?.applied,revision:previous?.revision};minuteCharts.set(id,chart);
        const starts=[...minuteCharts.values()].filter(c=>c.mode==='minute' && c.first).map(c=>c.first);
        const overnight=overnightChart();
        const today=overnight?.mode==='minute' && overnight.first ? overnightStart(overnight) : sessionDay()+' 08:00';
        const candidate=historyMode && starts.length?starts.sort().at(-1):today;
        const cutoff=historyBusy || (windowEnd || windowLive) && sharedCutoff ? (sharedCutoff || today) : historyMode && sharedCutoff && candidate>sharedCutoff ? sharedCutoff : candidate;
        if(atLatest){
            const domain=sliderDomain(mode),viewport=viewports.get(mode);
            if(domain && domain.last>viewport.last){
                const end=domain.position(domain.last);
                viewports.set(mode,{first:domain.at(Math.max(0,end-following.span)),last:domain.last});
            }
        }
        if(cutoff!==sharedCutoff || previous?.signature!==signature){sharedCutoff=cutoff;notifyCharts();}
        if(mode==='day' && testCards.includes(id) && !(dailyHistory && dailyCutoff)){
            const domain=dailyDomain();if(!domain)return viewportRange(chart,start,count);
            const key=`initial:${domain.first}:${domain.last}`;
            const index=values.findIndex(v=>dateParts(getDate(v)).slice(0,10)>=domain.first);
            const first=index<0?values.length:index;
            const end=values.findIndex(v=>dateParts(getDate(v)).slice(0,10)>domain.last);
            const size=Math.max(0,(end<0?values.length:end)-first),changed=chart.applied!==key || size>0&&!previous?.size;
            chart.applied=key;chart.size=size;
            const visible=changed?size:Math.min(count??size,size);
            return viewportRange(chart,changed?first:Math.max(first,Math.min(start,first+size-visible)),visible);
        }
        if(mode!=='minute' && !(mode==='day' && dailyHistory && dailyCutoff))return viewportRange(chart,start,count);
        const effective=mode==='day'?dailyCutoff:cutoff;
        // 위에서 만든 날짜 목록(시각순)에서 반으로 나눠 찾는다. 봉마다 날짜 글자를 다시 만들지 않는다(2026-11-22).
        let index=-1;{let low=0,high=dates.length;while(low<high){const middle=(low+high)>>1;if(dates[middle]>=effective)high=middle;else low=middle+1;}if(low<dates.length)index=low;}
        const rangeStart=index<0?values.length:index,size=values.length-rangeStart;
        const changed=chart.applied!==effective || chart.revision!==rangeRevision || (size>0 && !previous?.size) || previous?.mode!==mode;chart.applied=effective;chart.size=size;chart.revision=rangeRevision;
        // A blank pre-open draw leaves count=0. In the default live view the
        // available session must grow with incoming bars, rather than retaining
        // that empty (or first-bar-only) count until the mode is toggled.
        const liveRange=!viewports.has(mode) && viewportSource!==id;
        const visible=changed || liveRange?size:Math.min(count ?? values.length,size);
        return viewportRange(chart,changed?rangeStart:Math.max(rangeStart,Math.min(start,values.length-visible)),visible);
    }
    function sessionRange(values,getDate,depth=0) {
        const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
        const days=[...new Set([today,...values.map(v=>dateParts(getDate(v)).slice(0,10)).filter(d=>d<=today)])].sort();
        const first=days[Math.max(0,days.length-1-depth)];
        const start=values.findIndex(v=>{const day=dateParts(getDate(v)).slice(0,10);return day>=first && day<=today;});
        return start<0?{start:values.length,count:0}:{start,count:values.slice(start).filter(v=>dateParts(getDate(v)).slice(0,10)<=today).length};
    }
    function limitSessions(values,getDate,start,count,depth) {
        const range=sessionRange(values,getDate,depth),size=Math.min(count ?? values.length,range.count);
        return {start:Math.max(range.start,Math.min(start,range.start+range.count-size)),count:size};
    }
    function dailyDomain() {
        const viewport=viewports.get('day');
        const active=[...minuteCharts.values()].filter(c=>c.mode==='day' && c.dates.length && c.initialRangeReady!==false);
        // The comparison card follows the initial peer period. Its additional
        // connected futures history must not widen every chart after reload.
        const peers=active.filter(c=>!testCards.includes(c.id));
        const basis=!dailyHistory && peers.length?peers:active;
        const first=viewport?.first || (dailyHistory && dailyCutoff) || basis.map(c=>c.first).sort()[0];
        const last=viewport?.last || basis.map(c=>c.last).filter(Boolean).sort().at(-1);
        const days=[...new Set([first,last,...active.flatMap(c=>c.days || [])])].filter(d=>d>=first && d<=last).sort();
        if(!days.length)return null;
        return {first,last,days};
    }
    const plotMargins=new Map();
    function plotBounds(id,width,left,right) {
        if(!window.rankIndependentClient)return {left,right};
        const margin={left,right:width-right},previous=plotMargins.get(id);
        plotMargins.set(id,margin);
        if(!previous || previous.left!==margin.left || previous.right!==margin.right)notifyCharts();
        return {left:Math.max(...[...plotMargins.values()].map(p=>p.left)),right:width-Math.max(...[...plotMargins.values()].map(p=>p.right))};
    }
    let tradingAxisCache;
    if(typeof document!=='undefined')document.addEventListener?.('trading-calendar-updated',()=>{
        tradingAxisCache=null;rangeRevision++;
        for(const chart of minuteCharts.values())chart.applied=undefined;
        notifyCharts();
    });
    // 과거 분봉 구간 보기(2026-11-21): 일봉을 과거로 확대한 채 분봉을 고르면 일봉 화면에 보이는 모든 날의 분봉을 보여 준다
    // (2026-11-23 사용자 요청: 예전엔 가운데 봉 기준 좌우 10거래일만 받았다. 그리기가 가벼워져 화면의 일봉 전부로 넓힌다). windowEnd가 있는 동안 분봉 공통 축의 오른쪽 끝을 그 날로 묶고,
    // 카드는 기존 과거 조회(restoreHistoryRange)로 구간을 채운다. 날짜 커서 카드는 seek로 구간 끝 날짜부터 받는다.
    // 더 불러오기는 구간 왼쪽(더 과거)으로 잇고, 당일은 구간 보기를 끝낸다.
    const WINDOW_MAX=60;
    // 구간 보기를 끝낼 때 seek로 비운 카드는 오늘 분봉을 다시 받는다(다른 카드의 당일 버튼으로 끝나도).
    function leaveWindow(){
        for(const id of seekedWindows.keys())try{historyLoaders.get(id)?.state?.().leaveWindow?.();}catch{}
        seekedWindows.clear();
    }
    const clampWindow=last=>windowEnd && last>windowEnd?windowEnd:last;
    function dailyWindow(){
        const viewport=viewports.get('day'),daily=dailyDomain(),all=sliderDomain('day');
        // 확대하지 않았으면 평소대로 당일. 거꾸로 끌어 확대를 풀면 표시 범위가 전체로 남으므로(selectViewport) 전체를 보고 있어도 당일이다.
        if(!viewport || !daily || !all || daily.first<=all.first && daily.last>=all.last)return null;
        // 최신 봉(오늘)까지 보이게 확대했어도 화면의 모든 날 분봉을 보인다(2026-11-24 사용자 요청: 예전엔 오늘 분봉만 나왔다).
        // 이때는 오른쪽 끝을 묶지 않고 자동 갱신도 그대로 해 최신 분봉을 계속 그린다(live). 60거래일을 넘으면 최신 쪽 60일이다.
        const days=daily.days,live=daily.last>=all.last;
        if(live){const first=Math.max(0,days.length-WINDOW_MAX);return {center:days[Math.floor((first+days.length-1)/2)],from:days[first],to:days.at(-1),live:true};}
        // 한도 60거래일(2026-11-23 사용자 결정): 일봉을 더 넓게 본 채 분봉을 누르면 화면 가운데 봉을 중심으로 60거래일만 받는다.
        const center=Math.floor((days.length-1)/2),first=days.length>WINDOW_MAX?Math.max(0,Math.min(days.length-WINDOW_MAX,center-Math.floor(WINDOW_MAX/2))):0;
        return {center:days[center],from:days[first],to:days[Math.min(days.length,first+WINDOW_MAX)-1]};
    }
    // 구간 보기에 들어갈 때마다 카드가 구간 끝 날짜로 다시 가게 한다(2026-11-22). 일봉에 갔다가 같은 구간으로 다시 들어오면
    // 카드는 분봉 버튼으로 오늘을 받았는데 seek 기록이 남아 있어, 오늘부터 하루씩 거슬러 왔다(종목 수급 요청 500번).
    // live(최신 봉 포함): 오른쪽 끝을 묶지 않고(windowEnd 없음) 카드도 seek하지 않는다. 카드는 오늘 분봉을 받은 채 기존 과거 조회로
    // from까지 채우고, 자동 갱신이 최신 분봉을 계속 그린다. 왼쪽 끝은 windowLive 동안 from에 고정한다.
    function showWindow(from,to,live=false){
        // live는 seek하지 않으므로, 앞서 과거 구간으로 seek한 카드는 오늘 분봉으로 되돌린다(2026-11-24: 과거 구간을 본 뒤 오늘 포함
        // 확대로 들어오면 쏠림율이 옛 구간 자료를 그대로 들고 있어 더 불러오기가 그 앞까지 두 달을 한 번에 받았다).
        if(live)leaveWindow();else seekedWindows.clear();
        resetHistoryWork();viewports.delete('minute');historyMode=true;todayPinned=false;
        windowFirstDay=live?'':from;windowEnd=live?'':to+' 20:00';windowLive=!!live;
        const overnight=overnightChart();
        sharedCutoff=overnight?.mode==='minute'?previousOpenDay(from)+' 18:00':from+' 08:00';
        rangeRevision++;visibleHistoryAttempts.clear();
        for(const chart of minuteCharts.values())chart.applied=undefined;
        notifyCharts();scheduleVisibleHistory();
    }
    const minuteWindow=()=>windowEnd?{from:windowFirstDay,to:windowEnd.slice(0,10)}:null;
    // 구간으로 받는 분봉 캔들(ADR · 지수 · 지수 선물)의 첫 날(2026-11-27 오라클 장중 측정 1): 당일 보기에서 공통 축은 처음엔 오늘만이다가
    // 야간 선물 봉이 들어오면 전날까지 넓어진다. 오늘만 물은 요청 3~4건이 취소되고 전날부터 다시 나갔다. 당일 보기면 처음부터 전날부터 묻는다.
    function minuteRequestFirst(first){
        const day=String(first || '').slice(0,10);
        return day && !historyMode && !windowEnd && !windowLive && day===sessionDay()?previousOpenDay(day):day;
    }
    function minuteDomain(values=[],getDate=v=>v,useViewport=true) {
        const active=[...minuteCharts.values()].filter(c=>c.mode==='minute');
        // 카드가 넘긴 값은 시각순이라 처음 · 끝만 글자로 바꾼다(2026-11-22: 그릴 때마다 1만 5천 봉을 모두 바꾸고 정렬해 느렸다).
        const dateAt=i=>dateParts(getDate(values[i])).slice(0,16);
        const dates=values.length?[dateAt(0),...(values.length>1?[dateAt(values.length-1)]:[])]:[];
        const allDays=()=>values.map(v=>dateParts(getDate(v)).slice(0,10));
        const today=sessionDay();
        const localFirst=dates[0]?.slice(0,10) || today;
        const viewport=useViewport?viewports.get('minute'):null;
        const overnight=overnightChart();
        if(overnight?.mode==='minute' && overnight.first){
            const first=viewport?.first || sharedCutoff || overnightStart(overnight);
            const last=clampWindow(viewport?.last || active.map(c=>c.last).filter(v=>v && v>=first).sort().at(-1) || first);
            const calendar=window.TradingRefresh?.state?.days || {};
            const open=date=>![0,6].includes(new Date(date+'T00:00:00Z').getUTCDay()) && calendar[date]!==false;
            const epoch=kstEpochMinutes;
            const bounds=[first,last,...active.flatMap(c=>[c.first,c.last]),...dates].filter(Boolean).sort();
            const from=bounds[0].slice(0,10),to=bounds.at(-1).slice(0,10);
            void window.TradingRefresh?.ensureCalendar?.(from,to);
            const key=from+':'+to+':'+JSON.stringify(calendar);
            if(tradingAxisCache?.key!==key){
                const intervals=[];let total=0;
                const add=(start,end)=>{intervals.push({start,end,offset:total});total+=end-start;};
                for(let t=Date.parse(from+'T00:00:00+09:00')-86400000,end=Date.parse(to+'T00:00:00+09:00')+7*86400000;t<=end;t+=86400000){
                    const date=dateParts(t).slice(0,10),previous=dateParts(t-86400000).slice(0,10),minute=t/60000;
                    if(open(previous))add(minute,minute+362);
                    if(open(date))add(minute+480,minute+1440);
                }
                tradingAxisCache={key,intervals};
            }
            const intervals=tradingAxisCache.intervals;
            const locate=(value,field)=>{
                let low=0,high=intervals.length;
                while(low<high){const middle=(low+high)>>1;if(intervals[middle][field]<=value)low=middle+1;else high=middle;}
                return intervals[Math.max(0,low-1)];
            };
            const coordinate=t=>{
                const segment=locate(t,'start');
                return segment?segment.offset+Math.min(segment.end-segment.start,t-segment.start):t;
            };
            const origin=coordinate(epoch(first)),position=value=>coordinate(typeof value==='number'&&Number.isFinite(value)?Math.floor(value/60000):valueMinutes(value))-origin; // 숫자 시각은 글자로 바꾸지 않고 바로 분 단위로(2026-11-22)
            const at=n=>{
                const value=origin+n,segment=locate(value,'offset');
                return dateParts((segment?segment.start+value-segment.offset:value)*60000);
            };
            const days=[];for(let t=Date.parse(first.slice(0,10)+'T00:00:00+09:00'),end=Date.parse(last.slice(0,10)+'T00:00:00+09:00');t<=end;t+=86400000)days.push(dateParts(t).slice(0,10));
            return {first,last,days,offset:0,span:Math.max(1,position(last)),position,at,continuous:true,openDate:open};
        }
        const first=viewport?.first || (active.length ? (sharedCutoff || today+' 08:00') : localFirst+' 08:00');
        const latest=active.length ? active.map(c=>c.last).filter(v=>v && v>=first).sort().at(-1) : dates.at(-1);
        const now=new Date(Date.now()+9*3600000).toISOString().slice(0,16).replace('T',' ');
        const last=clampWindow(viewport?.last || latest || (now>=first?now:first));
        const days=[...new Set([first.slice(0,10),last.slice(0,10),...(active.length?active.flatMap(c=>c.days || []):allDays())])].filter(d=>d>=first.slice(0,10)&&d<=last.slice(0,10)).sort();
        const clock=date=>Number(date.slice(11,13))*60+Number(date.slice(14,16));
        const offset=clock(first)-480;
        const position=value=>{const date=dateParts(value),day=date.slice(0,10);return days.indexOf(day)*720+clock(date)-480-offset;};
        const span=Math.max(1,position(last));
        return {first,last,days,offset,span,position};
    }
    function sliderDomain(mode) {
        if(mode==='minute'){
            const domain=minuteDomain([],v=>v,false);
            return {...domain,at:position=>{
                if(domain.continuous)return domain.at(Math.round(position));
                const total=Math.round(position)+domain.offset,index=Math.min(domain.days.length-1,Math.max(0,Math.floor(total/720)));
                const minutes=480+total-index*720;
                return domain.days[index]+' '+String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
            }};
        }
        const active=[...minuteCharts.values()].filter(c=>c.mode==='day' && c.first);
        const first=dailyCutoff || active.map(c=>c.first).sort().at(-1),last=active.map(c=>c.last).sort().at(-1);
        if(!first || !last)return null;
        const days=[...new Set([first,last,...active.flatMap(c=>c.days)])].filter(d=>d>=first && d<=last).sort();
        return {first,last,span:Math.max(0,days.length-1),position:value=>days.indexOf(value.slice(0,10)),at:position=>days[Math.max(0,Math.min(days.length-1,Math.round(position)))]};
    }
    function sliderRange(mode) {
        const domain=sliderDomain(mode);if(!domain)return null;
        const viewport=viewports.get(mode) || domain;
        const start=Math.max(0,domain.position(viewport.first));
        const span=Math.max(0,Math.min(domain.span,domain.position(viewport.last)-start));
        return {domain,start,span,travel:Math.max(0,domain.span-span)};
    }
    function updateSlider(id,slider,busy=false) {
        const chart=minuteCharts.get(id);if(!chart)return;
        const range=sliderRange(chart.mode);if(!range)return;
        slider.dataset.sharedChart=id;slider.min='0';slider.max='10000';slider.step='1';
        slider.value=String(range.travel?Math.round(Math.min(range.travel,range.start)/range.travel*10000):0);
        slider.disabled=busy || range.travel===0;
    }
    function scrollViewport(id,value) {
        const chart=minuteCharts.get(id);if(!chart)return;
        const range=sliderRange(chart.mode);if(!range || !range.travel)return;
        const start=Math.round(Math.max(0,Math.min(10000,Number(value)))/10000*range.travel);
        viewports.set(chart.mode,{first:range.domain.at(start),last:range.domain.at(start+range.span)});notifyCharts();
    }
    // Select on the rendered common time axis, not a chart's private row count.
    function selectViewport(id,from,to) {
        const chart=minuteCharts.get(id);if(!chart)return;
        viewportSource=null;
        if(to<from){
            viewports.delete(chart.mode);
            const domain=chart.mode==='day'?dailyDomain():minuteDomain();
            if(domain)viewports.set(chart.mode,{first:domain.first,last:domain.last});
            notifyCharts();return;
        }
        const a=Math.max(0,Math.min(1,from)),b=Math.max(0,Math.min(1,to));
        let first,last;
        if(chart.mode==='day'){
            const domain=dailyDomain();if(!domain)return;
            first=domain.days[Math.floor(a*(domain.days.length-1))];
            last=domain.days[Math.ceil(b*(domain.days.length-1))];
        }else{
            const domain=minuteDomain();
            const at=fraction=>{
                if(domain.continuous)return domain.at(Math.round(fraction*domain.span));
                const position=domain.offset+Math.round(fraction*domain.span);
                const index=Math.max(0,Math.min(domain.days.length-1,Math.floor(position/720)));
                const minute=480+position-index*720;
                return domain.days[index]+' '+String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
            };
            first=at(a);last=at(b);
        }
        if(first && last){viewports.set(chart.mode,{first,last});notifyCharts();}
    }
    function sessionX(values,getDate,left,right,active,day=false) {
        if(!active){const daily=day?dailyDomain():null;return daily?value=>left+daily.days.indexOf(dateParts(value).slice(0,10))/Math.max(1,daily.days.length-1)*(right-left):null;}
        const domain=minuteDomain(values,getDate);
        return value=>left+domain.position(value)/domain.span*(right-left);
    }
    function minuteTicks(context,values,getDate,left,right) {
        if(right<=left)return [];
        const domain=minuteDomain(values,getDate),multiple=domain.days.length>1;
        const intervals=[1,2,5,10,15,30,60,120,240,360,720,1440,2880,5760];
        const step=intervals.find(n=>n>=domain.span/6) || Math.ceil(domain.span/6/720)*720;
        const boundaries=dayBoundaryPositions(left,right,domain);
        if(domain.span>=720 && boundaries.length){
            const labels=[];let edge=-Infinity;
            for(const tick of boundaries){
                const label=tick.date.slice(5,10).replace('-','/')+' 08:00',width=context.measureText(label).width;
                const labelX=Math.max(left+width/2,Math.min(right-width/2,tick.x));
                if(width<=right-left && labelX-width/2>=edge+16){labels.push({label,labelX});edge=labelX+width/2;}
            }
            return labels;
        }
        const offsets=[0];
        for(let n=step;n<domain.span;n+=step)offsets.push(n);
        offsets.push(domain.span);
        const labels=[];let previousRight=-Infinity;
        for(const offset of offsets){
            if(domain.continuous){
                const date=domain.at(offset),label=(multiple?date.slice(5,10).replace('-','/')+' ':'')+date.slice(11,16),width=context.measureText(label).width;
                const labelX=Math.max(left+width/2,Math.min(right-width/2,left+offset/domain.span*(right-left)));
                if(width<=right-left && labelX-width/2>=previousRight+16){labels.push({label,labelX});previousRight=labelX+width/2;}
                continue;
            }
            const total=offset+domain.offset,index=Math.min(domain.days.length-1,Math.floor(total/720));
            const minutes=480+total-index*720;
            const clock=String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(Math.floor(minutes%60)).padStart(2,'0');
            const label=(multiple?domain.days[index].slice(5).replace('-','/')+' ':'')+clock,width=context.measureText(label).width;
            const labelX=Math.max(left+width/2,Math.min(right-width/2,left+offset/domain.span*(right-left)));
            if(width>right-left || labelX-width/2<previousRight+16)continue;
            labels.push({label,labelX});previousRight=labelX+width/2;
        }
        return labels;
    }
    function eightTick(context,labels,left,right,active,label='08:00') {
        if(!active)return labels;
        if(minuteDomain().span>=720 && labels.some(t=>t.label.endsWith('08:00')))return labels;
        const width=context.measureText(label).width;
        if(width>right-left)return [];
        const first={label,labelX:left+width/2};
        return [first,...labels.filter(p=>p.label!==label && p.labelX-context.measureText(p.label).width/2>=left+width+16)];
    }
    function sessionStartLabel(values,getDate) {
        const domain=minuteDomain(values,getDate);
        return (domain.days.length>1?domain.first.slice(5,10).replace('-','/')+' ':'')+domain.first.slice(11,16);
    }
    function dayBoundaryPositions(left,right,domain=minuteDomain(),clock='08:00') {
        return domain.days.filter(day=>domain.openDate?domain.openDate(day):!domain.continuous || ![0,6].includes(new Date(day+'T00:00:00Z').getUTCDay()))
            .map(day=>({date:day,x:left+domain.position(day+' '+(typeof clock==='function'?clock(day):clock))/domain.span*(right-left)}))
            .filter(p=>Number.isFinite(p.x)&&p.x>=left&&p.x<=right);
    }
    // Regular-session open (2026-11-20): dashed, same colour as the 08:00 day separator. 09:00, or later on a
    // delayed-open day (수능일 10:00, 새해 첫 거래일) from the server's openDelays in /api/trading-session.
    const openClock=day=>{const minutes=540+(Number(window.TradingRefresh?.state?.openDelays?.[day]) || 0);return String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');};
    const openPositions=(left,right,domain=minuteDomain())=>dayBoundaryPositions(left,right,domain,openClock);
    function drawDayBoundaries(context,left,right,top,bottom) {
        const domain=minuteDomain();
        context.save();context.strokeStyle='#94a3b8';context.lineWidth=1;context.setLineDash([]);
        for(const {x} of dayBoundaryPositions(left,right,domain)){context.beginPath();context.moveTo(x,top);context.lineTo(x,bottom);context.stroke();}
        context.setLineDash([3,3]);
        for(const {x} of openPositions(left,right,domain)){context.beginPath();context.moveTo(x,top);context.lineTo(x,bottom);context.stroke();}
        context.restore();
    }
    const shortMarketName=text=>String(text).replace(/KOSPI/g,'KSP').replace(/KOSDAQ/g,'KDQ');
    function marketChoice(name, choices, value, label) {
        const group=document.createElement('div');group.className='rank-market-choice';group.setAttribute('role','radiogroup');group.setAttribute('aria-label',label);
        let selected=value;
        Object.defineProperty(group,'value',{get:()=>group.querySelector('input:checked')?.value || selected,set:value=>{selected=value;group.querySelectorAll('input').forEach(input=>input.checked=input.value===value);}});
        Object.defineProperty(group,'selectedOptions',{get:()=>[...group.querySelectorAll('input:checked')].map(input=>({textContent:input.dataset.label || input.parentElement.textContent}))});
        group.setChoices=choices=>{
            const signature=JSON.stringify(choices);if(group.dataset.choices===signature)return;
            group.dataset.choices=signature;
            group.replaceChildren(...choices.map(([value,text])=>{
                const item=document.createElement('label'),input=document.createElement('input');input.type='radio';input.name='rank-market-'+name;input.value=value;input.checked=value===selected;
                // Card headers are narrow: show KSP/KDQ, keep the full market name for the tooltip, screen readers and callers.
                const short=shortMarketName(text);input.dataset.label=text;if(short!==text){item.title=text;input.setAttribute('aria-label',text);}
                item.append(input,document.createTextNode(short));return item;
            }));
        };
        group.addEventListener('change',event=>{selected=event.target.value;});group.setChoices(choices);return group;
    }
    function validCandle(point) {
        return ['open','high','low','close'].every(key=>Number.isFinite(point?.[key]) && point[key]>0) &&
            point.low<=Math.min(point.open,point.close) && point.high>=Math.max(point.open,point.close);
    }
    function candleLabel(area, text) {
        let label=area.querySelector('.rank-candle-label,.volatility-candle-label,.market-candle-label');
        if(!label){label=document.createElement('span');area.prepend(label);}
        if(label.className!=='rank-candle-label')label.className='rank-candle-label';
        if(label.textContent!==(text || ''))label.textContent=text || '';
        label.hidden=!text;
        if(label.title!==(text || ''))label.title=text || '';
        const canvas=area.querySelector('canvas');
        if(canvas && text && canvas.getAttribute('aria-label')!==text+' 캔들차트')canvas.setAttribute('aria-label',text+' 캔들차트');
    }
    // OHLC 봉 그리기(2026-11-23): 같은 색 봉의 꼬리를 한 경로로 모아 색마다 한 번만 긋는다. 카드마다 봉 1만 5천 개를 하나씩
    // stroke 하던 것이 과거 분봉 구간 그리기의 큰 몫이었다. x는 봉의 x 좌표, y는 가격의 y 좌표를 돌려준다.
    function drawOhlc(ctx,rows,x,y,width){
        ctx.lineWidth=1;
        for(const [color,up] of [['#e11d48',true],['#2563eb',false]]){
            ctx.strokeStyle=ctx.fillStyle=color;ctx.beginPath();
            for(const p of rows){if((p.close>=p.open)!==up)continue;const px=x(p);ctx.moveTo(px,y(p.high));ctx.lineTo(px,y(p.low));}
            ctx.stroke();
            for(const p of rows){if((p.close>=p.open)!==up)continue;const open=y(p.open),close=y(p.close);ctx.fillRect(x(p)-width/2,Math.min(open,close),width,Math.max(1,Math.abs(open-close)));}
        }
    }
    function candleLayout(rows,getLow,getHigh,x,height,left,right) {
        let low=Infinity,high=-Infinity;for(const r of rows){const l=getLow(r),h=getHigh(r);if(l<low)low=l;if(h>high)high=h;}
        const pad=Math.max(1,(high-low)*.1),top=10,bottom=height-30;
        const positions=rows.map((p,i)=>x(p,i)).sort((a,b)=>a-b);
        const spacing=positions.slice(1).map((v,i)=>v-positions[i]).filter(v=>v>0);
        const width=Math.max(1,Math.min(8,(spacing.length?Math.min(...spacing):(right-left))*.7));
        const minimum=Math.max(0,low-pad),maximum=high+pad;
        return {top,bottom,minimum,maximum,width,y:v=>bottom-(v-minimum)/Math.max(1,maximum-minimum)*(bottom-top)};
    }
    function todayButton(panel,selector,getMode,onToday) {
        const minute=panel.querySelector(selector);if(!minute)return;
        const button=document.createElement('button');button.type='button';button.className='chart-today-button';button.textContent='당일';
        minute.after(button);button.addEventListener('click',()=>{showToday();onToday();});
        const update=()=>{button.hidden=getMode()!=='minute';};
        new MutationObserver(update).observe(minute,{attributes:true,attributeFilter:['class','aria-pressed']});update();return button;
    }
    if(typeof document!=='undefined') {
        // Pinning isolates market selection; interval and viewport synchronization remain shared.
        const pinStorage=window.rankIndependentClient?sessionStorage:localStorage;
        const pinnedMarkets=new Set();
        const pinPainters=new Map();
        const persistPins=()=>{try { pinStorage.setItem('rankPinnedMarketsV1',JSON.stringify([...pinnedMarkets])); } catch {}};
        window.getRankMarketPins=()=>[...pinnedMarkets];
        window.applyRankMarketPins=value=>{
            if(!Array.isArray(value))return;
            pinnedMarkets.clear();value.filter(id=>typeof id==='string').forEach(id=>pinnedMarkets.add(id));
            persistPins();for(const paint of pinPainters.values())paint();
        };
        try { const saved=JSON.parse(pinStorage.getItem('rankPinnedMarketsV1') || '[]'); if(Array.isArray(saved))saved.filter(id=>typeof id==='string').forEach(id=>pinnedMarkets.add(id)); } catch {}
        const marketPinned=element=>pinnedMarkets.has(element.closest('.panel')?.id);
        function attachMarketPins() {
            for(const group of document.querySelectorAll('#tab_rank .rank-market-choice[role="radiogroup"]')) {
                const panel=group.closest('.panel');
                if(!panel?.id || panel.querySelector(':scope > .rank-market-pin'))continue;
                const button=document.createElement('button');button.type='button';button.className='rank-market-pin';
                function paintPin() {
                    const locked=pinnedMarkets.has(panel.id);
                    button.setAttribute('aria-pressed',String(locked));
                    button.setAttribute('aria-label',locked?'시장 선택 고정 해제':'시장 선택 고정');
                    button.title=locked?'시장 선택 고정됨 · 클릭하여 동기화 허용':'시장 선택 고정 · 다른 카드와 시장 동기화 차단';
                    button.innerHTML='<svg viewBox="0 0 28 24" aria-hidden="true"><path d="M5 2h10v2l-2 1v5l3 3v2H4v-2l3-3V5L5 4zM9 15h2v6H9z"/>'+(locked?'<path d="M18 13v-3a3 3 0 0 1 6 0v3" fill="none" stroke="currentColor" stroke-width="2"/><rect x="17" y="12" width="8" height="9" rx="1"/>':'')+'</svg>';
                }
                button.addEventListener('click',()=>{
                    if(pinnedMarkets.has(panel.id))pinnedMarkets.delete(panel.id);else pinnedMarkets.add(panel.id);
                    persistPins();
                    paintPin();
                    if(typeof saveAppData==='function')saveAppData();
                });
                pinPainters.set(panel.id,paintPin);
                paintPin();panel.classList.add('has-market-pin');panel.append(button);
            }
        }
        const pinObserver=new MutationObserver(attachMarketPins);
        function watchMarketPins(){attachMarketPins();pinObserver.observe(document.body,{childList:true,subtree:true});}
        if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',watchMarketPins,{once:true});else watchMarketPins();
        let syncingMarket=false;
        document.addEventListener('change',event=>{
            const input=event.target;
            if(syncingMarket || !input.matches?.('.rank-market-choice input[type="radio"]') || !input.closest('#tab_rank') || marketPinned(input))return;
            syncingMarket=true;
            try{
                for(const group of document.querySelectorAll('#tab_rank .rank-market-choice[role="radiogroup"]')){
                    if(group===input.closest('.rank-market-choice') || marketPinned(group))continue;
                    const peer=[...group.querySelectorAll('input[type="radio"]')].find(peer=>peer.value===input.value && !peer.disabled);
                    if(peer && !peer.checked)peer.click();
                }
            }finally{syncingMarket=false;}
        });
        // Local handlers choose the source time first; peers use their own hover rendering.
        document.addEventListener('mousemove',event=>{
            if(!event.target.matches?.('canvas') || event.buttons)return;
            const entry=Object.entries(viewportPanels).find(([,panel])=>event.target.closest('#'+panel));
            if(entry)synchronizeHover(entry[0]);
        });
        for(const type of ['mouseleave','pointerdown','pointercancel'])document.addEventListener(type,event=>{
            if(!event.target.matches?.('canvas'))return;
            const entry=Object.entries(viewportPanels).find(([,panel])=>event.target.closest('#'+panel));
            if(entry)synchronizeHover(entry[0],true);
        },true);
        // Local handlers update their range first; publish it to peers after the event.
        for(const type of ['click','input','wheel','pointerup'])document.addEventListener(type,event=>{
            const target=event.target;
            if(type==='input' && target.dataset?.sharedChart){
                scrollViewport(target.dataset.sharedChart,target.value);event.stopImmediatePropagation();return;
            }
            const control=type==='click'?target.closest?.('.concentration-controls button'):type==='input'?target.matches?.('input[type="range"]'):target.matches?.('canvas');
            if(!control)return;
            const entry=Object.entries(viewportPanels).find(([,panel])=>target.closest?.('#'+panel));
            if(!entry)return;
            const id=entry[0];viewportSource=id;
            const chart=minuteCharts.get(id);viewportBefore=chart?`${chart.start}:${chart.count}`:null;
        },true);
        for(const type of ['click','input','wheel','pointerup'])document.addEventListener(type,()=>{
            const id=viewportSource,chart=minuteCharts.get(id);viewportSource=null;
            if(chart && `${chart.start}:${chart.count}`!==viewportBefore)synchronizeViewport(id);
            viewportBefore=null;
        });
        const selector='button[data-chart-mode],button[data-mode],button[data-adr-mode],button[data-breadth-mode],button[data-rank-mode]';
        const buttonMode=button=>button.dataset.chartMode || button.dataset.mode || button.dataset.adrMode || button.dataset.breadthMode || button.dataset.rankMode;
        let modeRevision=0,dispatchingMode=false;
        function synchronizeMode(mode) {
            const window_=mode==='minute' && [...minuteCharts.values()].some(c=>c.mode==='day')?dailyWindow():null;
            resetHistoryWork();viewports.delete(mode);pendingHistoryTargets.delete(mode);
            const revision=++modeRevision;
            if(mode==='day' && [...minuteCharts.values()].some(c=>c.mode==='minute')){dailyHistory=false;dailyCutoff='';}
            if(mode==='minute'){if(window_)showWindow(window_.from,window_.to,window_.live);else showToday();}
            function apply() {
                if(revision!==modeRevision)return;
                let pending=false;dispatchingMode=true;
                try {
                    for(const panel of document.querySelectorAll('#tab_rank .panel')) {
                        const target=[...panel.querySelectorAll(selector)].find(button=>buttonMode(button)===mode);
                        // Daily-only charts keep their day button when minute is selected.
                        if(!target || target.classList.contains('active'))continue;
                        if(!target.disabled)target.click();
                        if(!target.classList.contains('active'))pending=true;
                    }
                } finally {dispatchingMode=false;}
                if(pending)setTimeout(apply,100);
                else if(typeof saveAppData==='function')saveAppData();
            }
            queueMicrotask(apply);
        }
        document.addEventListener('click',event=>{
            if(dispatchingMode)return;
            const button=event.target.closest?.(selector);
            if(!button || button.disabled || !button.closest('#tab_rank .panel'))return;
            const mode=buttonMode(button);
            if(mode==='day' || mode==='minute')synchronizeMode(mode);
        },true);
    }
    function loadingBar(area, busy, label = '지표') {
        if (!area) return;
        area.setAttribute('aria-busy', String(!!busy));
        let bar=area.querySelector(':scope > .rank-chart-loading');
        if (!bar && busy) {
            bar=document.createElement('div');bar.className='efriend-loading-overlay rank-chart-loading';
            bar.setAttribute('role','progressbar');bar.innerHTML='<span class="efriend-loading-spinner"></span><b></b>';area.append(bar);
        }
        if(bar){bar.hidden=!busy;bar.setAttribute('aria-label',`${label} 조회 중`);bar.querySelector('b').textContent=`${label} 조회 중…`;}
    }
    function intradayGap(a,b,close=1200) {
        if(!a || !b || b-a<=60000)return false;
        const x=new Date(a+32400000),y=new Date(b+32400000);
        return x.toISOString().slice(0,10)===y.toISOString().slice(0,10)
            && x.getUTCHours()*60+x.getUTCMinutes()>=480
            && y.getUTCHours()*60+y.getUTCMinutes()<=close;
    }
    function concentrationCumulative(points) {
        const result=new Map();let day,stock=0,market=0,stockReady=false,marketReady=false;
        for(const p of [...points].sort((a,b)=>String(a.time).localeCompare(String(b.time)))){
            const d=p.time.slice(0,8),clock=p.time.slice(8,12);
            if(d!==day){day=d;stock=market=0;stockReady=marketReady=false;}
            if(clock==='0800')stockReady=true;if(clock==='0900')marketReady=true;
            if(Number.isFinite(p.stock_turnover))stock+=p.stock_turnover;else stockReady=false;
            if(clock>='0900'){if(Number.isFinite(p.market_turnover))market+=p.market_turnover;else marketReady=false;}
            result.set(p.time,Object.hasOwn(p,'cumulative_value')?p.cumulative_value:stockReady&&marketReady&&market>0?stock/market*100:null);
        }
        return result;
    }
    // 지난 구간 가격 캔들 함께 쓰기(2026-11-23). 시장 거래대금 · 신고신저 · 시장 수급 카드가 같은 지수 1분봉(과거 구간 940KB)을
    // 따로따로, 카드마다 두 번씩 받아 해석했다(오라클 측정: 화면을 열 때마다 6~9번). 오늘이 들지 않은 범위는 1분 동안 한 번 받은 것을
    // 같이 쓴다. 받은 값은 카드가 고치지 않고 읽기만 한다. 카드가 그만 받으면(abort) 그 카드만 그만 기다리고, 받기는 계속한다.
    const sharedFetches=new Map();
    function sharedFetch(url,options={}){
        const to=new URL(url,location.href).searchParams.get('to') || '',today=kstDay(Date.now()).replaceAll('-','');
        const fetcher=window.RankChartCache?.fetch || fetch;
        // 오늘이 든 범위는 받는 중인 요청만 같이 기다리고, 끝난 결과는 다시 쓰지 않는다(2026-12-02 오라클 측정 6:
        // 같은 ADR 캔들 451KB를 카드 셋이 동시에 따로 받아 각각 2.3초).
        const live=!(/^\d{8}$/.test(to) && to<today);
        let entry=sharedFetches.get(url);
        if(!entry || entry.done || Date.now()-entry.at>60000){
            const task=(async()=>{const r=await fetcher(url);const data=await r.json();return {ok:r.ok,status:r.status,data};})();
            const created={at:Date.now(),task,live};entry=created;sharedFetches.set(url,created);
            const forget=()=>{if(sharedFetches.get(url)===created)sharedFetches.delete(url);};
            task.then(v=>{if(!v.ok || live){created.done=true;forget();}},()=>{created.done=true;forget();});
            while(sharedFetches.size>20)sharedFetches.delete(sharedFetches.keys().next().value);
        }
        // 기다리던 카드들이 한 작업 안에서 한꺼번에 처리하지 않도록 카드마다 차례를 나눠 넘긴다.
        const signal=options.signal,wrap=v=>({ok:v.ok,status:v.status,json:async()=>v.data});
        if(signal?.aborted)return Promise.reject(new DOMException('The operation was aborted.','AbortError'));
        return new Promise((resolve,reject)=>{
            const abort=()=>reject(new DOMException('The operation was aborted.','AbortError'));
            signal?.addEventListener('abort',abort,{once:true});
            entry.task.then(v=>setTimeout(()=>{signal?.removeEventListener('abort',abort);if(!signal?.aborted)resolve(wrap(v));},0),e=>{signal?.removeEventListener('abort',abort);reject(e);});
        });
    }
    // 화면 복귀(visibilitychange) 새로고침도 자동 갱신과 같이 건너뛸지(2026-11-25): 더 불러오기가 도는 동안이나 과거 분봉 구간을 보는 동안.
    // 측정 4)에서 80초 과거 조회 도중 탭으로 돌아오자 수급 카드 넷이 오늘 분봉을 다시 받았다.
    const skipMinuteRefresh=()=>historyBusy || !!windowEnd;
    // 받았거나 받는 중인 구간 캔들 범위(앞 · 끝 날짜로 끝나는 키)가 새 범위를 이미 덮는지(2026-12-02 오라클 측정 2 · 8 · 9).
    // 더 불러오기가 넓힌 범위(ensureRange)를 받는 동안 그리기가 옛 공통 축 범위로 캔들을 다시 물어 넓은 요청을 끊고,
    // 끝난 뒤 넓은 범위를 다시 받았다. 덮이면 묻지 않는다. 오늘 새 봉은 카드가 갱신 때 키를 비워 다시 받는다.
    function rangeCovers(have,key){
        if(!have || !key)return false;
        const a=String(have).split(':'),b=String(key).split(':'),day=v=>String(v||'').replaceAll('-','');
        if(a.length!==b.length || a.length<3 || a.slice(0,-2).join(':')!==b.slice(0,-2).join(':'))return false;
        return day(a.at(-2))<=day(b.at(-2)) && day(a.at(-1))>=day(b.at(-1));
    }
    window.RankChartAxis={skipMinuteRefresh,rangeCovers,previousOpenDay,minuteRequestFirst,kstDay,sharedFetch,drawOhlc,kstMinute,dayBoundaryPositions,showWindow,minuteWindow,dailyWindow,openPositions,drawDayBoundaries,concentrationCumulative,loadingBar,intradayGap,restoreHistoryRange,marketChoice,validCandle,candleLabel,selectViewport,plotBounds,registerHover,synchronizeHover,matchesHover,updateSlider,scrollViewport,synchronizeViewport,refreshOrder,refreshCharts,registerHistoryLoader,requestHistory,showHistory,showToday,sessionDay,sharedRange,dailyDomain,minuteDomain,ticks,todayRange,limitToday,sessionRange,limitSessions,sessionX,eightTick,sessionStartLabel,candleLayout,todayButton};
})();
