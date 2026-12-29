// 2026-12-30: 쏠림율 카드가 키움 분봉 429(한도 초과)를 한 번 받으면 쏠림율이 0으로 남고 35초 뒤에도 회복하지 않았다(오라클 12/29 21:48 측정).
// 이제 429이면 짧은 간격으로 최대 3번 자동으로 다시 조회하고, 사용자 조작(종목 바꿈 · 일/분 버튼)이 끼면 멈춘다.
// 2026-11-16: 쏠림율 1분봉 사라짐. The chart cache kept the first concentration page in memory (up to 16 h) together with
// its server history cursor, but the server forgets that cursor after 30 minutes or a restart. Switching 삼성전자 →
// SK하이닉스 → 삼성전자 then served the cached first page with a dead cursor, the history read got 410 "과거 조회가 만료",
// and only today's minutes were left. Now a 410 drops cached pages with that cursor and the card starts a new session.
const fs=require('node:fs'),assert=require('node:assert/strict'),{chromium}=require('playwright');
(async()=>{const browser=await chromium.launch({headless:true,channel:'msedge'});try{const page=await browser.newPage({viewport:{width:2400,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
const html=fs.readFileSync('public/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,'');
const t=Date.parse('2026-10-23T09:00:00+09:00'),p={t,open:2500,high:2510,low:2490,close:2505};
// Concentration server: first page = 10/23, history cursor → 10/22. Sessions are forgotten on "restart".
let sessions=new Map(),serial=0,fail429=0,rejected=0;const calls=[];
const point=(time,value)=>({time,value,stock_price:100,stock_open:99,stock_high:101,stock_low:98});
await page.route('https://market-page.test/**',route=>{const url=new URL(route.request().url());
if(url.pathname==='/api/auth/session')return route.fulfill({json:{authenticated:true,user:{email:'chart-test@example.test'}}});
if(['/api/concentration-chart','/api/kis-concentration-chart','/api/ls-concentration-chart'].includes(url.pathname)){
 const input=route.request().postDataJSON();calls.push(url.pathname+':'+input.code+':'+(input.cursor||'-'));
 if(input.mode!=='minute'||input.prices_only)return route.fulfill({json:{success:true,mode:input.mode,market:'K',points:[point(input.mode==='minute'?'20261023090000':'20261023',10)],warnings:[],has_more:false}});
 if(fail429>0&&!input.cursor){fail429--;rejected++;return route.fulfill({status:429,json:{success:false,error:'Request failed with status code 429'}});}
 if(input.cursor){
  const s=sessions.get(input.cursor);
  if(!s||s.code!==input.code)return route.fulfill({status:410,json:{success:false,error:'과거 조회가 만료되었습니다. 일/분 버튼을 눌러 다시 조회해 주세요.'}});
  sessions.delete(input.cursor);
  return route.fulfill({json:{success:true,mode:'minute',market:'K',points:[point('20261022090000',30),point('20261022090100',31)],warnings:[],has_more:false}});
 }
 const cursor='c'+(++serial);sessions.set(cursor,{code:input.code});
 return route.fulfill({json:{success:true,mode:'minute',market:'K',cursor,has_more:true,points:[point('20261023090000',input.code==='005930'?20:40),point('20261023090100',21)],warnings:[]}});
}
if(['/api/kis-turnover/chart','/api/ls-turnover/chart'].includes(url.pathname))return route.fulfill({json:{success:true,markets:{kospi:[{...p,market_turnover:3e12}],kosdaq:[{...p,market_turnover:1e12}]},warnings:[],has_more:false}});
if(['/api/market-supply/chart','/api/ls-market-supply/chart','/api/kiwoom-market-supply/chart'].includes(url.pathname))return route.fulfill({json:{success:true,points:[{t,foreign:100,program:-50,institution:40,individual:-90}],candles:[p],warnings:[],has_more:false}});
if(['/api/kis-supply/chart','/api/ls-supply/chart'].includes(url.pathname))return route.fulfill({json:{success:true,points:[{t,foreign:100,institution:-30,program:200}],candles:[p],warnings:[],has_more:false,date:'2026-10-23',available_dates:['2026-10-23']}});
if(url.pathname==='/api/supply/watchlist')return route.fulfill({json:{success:true,stocks:[{code:'005930',name:'삼성전자'}],archive:[{code:'005930',name:'삼성전자'}],revision:1}});
if(url.pathname==='/api/chart-reference')return route.fulfill({json:{points:[p],has_more:false}});
if(url.pathname.startsWith('/api/'))return route.fulfill({json:{success:true,points:[p],markets:{kospi:[p],kosdaq:[p]},dates:['2026-10-23'],series:{highs:{points:[]},lows:{points:[]},vix:{points:[]},vkospi:{points:[]},'fear-greed':{points:[]},'high-yield-spread':{points:[]}},warnings:[],has_more:false}});
return route.fulfill({contentType:'text/html',body:html});});
await page.goto('https://market-page.test/');await page.addStyleTag({content:fs.readFileSync('public/style.css','utf8')+'#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}'});
// After the close (the user's case): the cache does not refresh in the background, so the cached cursor is served as is.
await page.evaluate(()=>{const closed=Date.now()-6*3600000;window.TradingRefresh={allows:()=>false,allowsUrl:()=>false,closedAt:()=>closed,closedAtUrl:()=>closed};});
for(const file of ['rank-chart-cache.js','rank-chart-axis.js','rank-supply-guide.js','concentration-chart.js','rank-turnover-chart.js','rank-volatility-chart.js','rank-supply-chart.js','rank-market-supply-chart.js','rank-connection-status.js'])await page.addScriptTag({path:'public/'+file});
await page.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));await page.waitForFunction(()=>document.getElementById('combinedConcentrationChartPanel'));
const st=()=>page.evaluate(()=>{const s=getCombinedRankChartState();return {code:s.selection?.code,mode:s.mode,busy:s.busy,times:s.points.map(p=>p.time),status:s.status};});
const idle=async code=>{await page.waitForFunction(c=>{const s=getCombinedRankChartState();return s.selection?.code===c&&s.mode==='minute'&&!s.busy&&s.points.length;},code);await page.waitForTimeout(300);};
await page.evaluate(()=>{window.rankChartRetryDelays=[300,600,900];});
const waitLoaded=(code,ms)=>page.waitForFunction(c=>{const s=getCombinedRankChartState();return s.selection?.code===c&&s.mode==='minute'&&!s.busy&&s.points.some(p=>p.value!=null);},code,{timeout:ms});
// 1) 429 두 번 뒤 성공: 사람이 다시 누르지 않아도 값이 채워지고 실패 문구가 사라진다.
fail429=2;
await page.evaluate(()=>selectRankChartStock({code:'005930',name:'삼성전자',market:'K'}));
await page.locator('#combinedConcentrationChartPanel [data-chart-mode="minute"]').click();
await waitLoaded('005930',15000);
let s=await st();
assert.equal(rejected,2,'429 두 번을 받았다');
assert.doesNotMatch(s.status,/429/,'성공 뒤 실패 문구가 남지 않는다: '+JSON.stringify(s));
// 2) 429가 계속되면 3번만 다시 해 보고 멈춘다(증권사를 계속 두드리지 않는다).
rejected=0;fail429=99;
await page.evaluate(()=>selectRankChartStock({code:'000660',name:'SK하이닉스',market:'K'}));
await page.waitForFunction(()=>/429/.test(getCombinedRankChartState().status)&&!getCombinedRankChartState().busy,null,{timeout:10000});
await page.waitForTimeout(2500);
assert.equal(rejected,4,'처음 1번 + 자동 재시도 3번에서 멈춘다: '+rejected);
s=await st();assert.match(s.status,/429/);
// 3) 재시도를 기다리는 중 사용자가 다른 종목을 고르면 이전 종목의 재시도는 취소된다.
rejected=0;fail429=1;
await page.evaluate(()=>selectRankChartStock({code:'005930',name:'삼성전자',market:'K'}));
await page.waitForFunction(()=>/429/.test(getCombinedRankChartState().status),null,{timeout:5000});
await page.evaluate(()=>selectRankChartStock({code:'000660',name:'SK하이닉스',market:'K'}));
await waitLoaded('000660',10000);
await page.waitForTimeout(1500);
s=await st();assert.equal(s.code,'000660');assert.equal(rejected,1,'취소된 재시도가 추가 호출을 만들지 않았다: '+rejected);
assert.deepEqual(errors,[]);
console.log('Concentration 429: auto retry recovers, stops after 3, cancelled on selection change');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
