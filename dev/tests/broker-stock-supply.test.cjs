const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {createBrokerStockSupply,programRecords,lsInvestors}=require('../../broker-stock-supply');
const instant=Date.parse('2026-10-26T10:05:20+09:00');
function frame(code,time,value){return `0|H0UNPGM0|1|${[code,time,'999','888','777','666',value,'555','444','333','222'].join('^')}`;}
test('websocket parsing selects net shares, rejects amounts, unknown markets and malformed frames',()=>{
 assert.deepEqual(programRecords('kis',frame('005930','100520','-123')),[{code:'005930',time:'100520',value:-123}]);
 const two=frame('005930','100520','0').replace('|1|','|2|')+'^'+frame('000660','100519','456').split('|')[3];
 assert.equal(programRecords('kis',two)[1].value,456);
 assert.equal(programRecords('kis',two.replace('H0UNPGM0','H0STPGM0')).length,0);
 assert.equal(programRecords('kis',frame('005930','100520','2').replace('|1|','|2|')).length,0);
 assert.equal(programRecords('ls',JSON.stringify({header:{tr_cd:'UPH',tr_key:'U005930   '},body:{time:'100520',tvol:0,tval:99999}}))[0].value,0);
 assert.equal(programRecords('ls',JSON.stringify({header:{tr_cd:'UPH',tr_key:'K005930   '},body:{time:'100520',tvol:1}})).length,0);
 assert.deepEqual(lsInvestors({tjj0008_vol:0,tjj0016_vol:-100,tjj0018_vol:''}),{individual:0,foreign:-100,institution:null});
});
function fixture(t,broker='kis',extra={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'broker-stock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let at=instant,watch=[{code:'005930'}];const sockets=[],calls=[],logs=[];
 class Socket extends EventEmitter{constructor(){super();this.readyState=0;this.sent=[];sockets.push(this);}send(raw){this.sent.push(JSON.parse(raw));}terminate(){this.readyState=3;}ping(){}open(){this.readyState=1;this.emit('open');}ack(ok=true){const m=broker==='kis'?{header:{tr_id:'H0UNPGM0'},body:{rt_cd:ok?'0':'1'}}:{header:{tr_cd:'UPH',rsp_cd:ok?'00000':'99999'},body:{}};this.emit('message',JSON.stringify(m));}}
 const http={post:async(url,body)=>{calls.push({url,body});if(url.endsWith('/Approval'))return{data:{approval_key:'private'}};if(body.t1717InBlock)return{data:{rsp_cd:'00000',t1717OutBlock:[{date:'20261026',tjj0008_vol:0,tjj0016_vol:-2,tjj0018_vol:3}]}};return {data:{rsp_cd:'00000',t1637OutBlock1:[]}};},get:async(url,options)=>{calls.push({url,params:options&&options.params});if(url.endsWith('investor-trend-estimate'))return{data:{rt_cd:'0',output2:[{bsop_hour_gb:'2',frgn_fake_ntby_qty:'12',orgn_fake_ntby_qty:'0'},{bsop_hour_gb:'1',frgn_fake_ntby_qty:'8',orgn_fake_ntby_qty:'5'}]}};if(url.endsWith('investor-trade-by-stock-daily'))return{data:{rt_cd:'0',output2:[{stck_bsop_date:'20261023',prsn_ntby_qty:1,frgn_ntby_qty:2,orgn_ntby_qty:3}]}};return{data:{rt_cd:'0',output:[{stck_bsop_date:'20261023',whol_smtn_ntby_qty:'-40'}]}};}};
 const supply={summary:()=>({stocks:watch,archive:[{code:'005930'},{code:'000660'}]}),confirmMarket:async()=>true,candles:async()=>({points:[{t:Date.parse('2026-10-23T00:00:00+09:00'),close:100}],has_more:false})};
 const service=createBrokerStockSupply({broker,directory:dir,http,credentials:()=>({domain:'https://broker.test',appKey:'private',secretKey:'private'}),getToken:async()=>'private',supply,now:()=>at,Socket,pause:async()=>{},log:m=>logs.push(m),...extra});
 t.after(()=>service.stop());return{service,sockets,calls,http,logs,setTime:x=>at=x,setWatch:x=>watch=x};
}
test('completed minute, actual zero, out of order/future/stale data and unregistered code stay distinct',async t=>{
 const f=fixture(t);f.service.start();await f.service.collect();const s=f.sockets[0];s.open();s.ack();
 s.emit('message',frame('005930','100518','123'));s.emit('message',frame('005930','100519','0'));s.emit('message',frame('005930','100517','555'));
 s.emit('message',frame('000660','100519','999'));s.emit('message',frame('005930','100521','999'));s.emit('message',frame('005930','100000','999'));
 assert.equal((await f.service.query({code:'005930',mode:'minute'})).points.length,0);
 f.setTime(instant+60000);f.service.flush();const p=(await f.service.query({code:'005930',mode:'minute'})).points[0];
 assert.equal(p.program,0);assert.equal(p.foreign,12);assert.equal(p.institution,0);assert.equal(p.individual,undefined);
 assert.equal(p.program_at,Date.parse('2026-10-26T10:05:19+09:00'));
});
test('shared watchlist removal unsubscribes even when empty, reconnect restores subscriptions',async t=>{
 const f=fixture(t,'ls');f.service.start();await f.service.collect();let s=f.sockets[0];s.open();s.ack();
 assert.equal(s.sent[0].body.tr_key,'U005930   ');
 f.setWatch([]);await f.service.collect();assert.equal(s.sent[1].header.tr_type,'4');s.ack();
 f.setWatch([{code:'000660'}]);await f.service.collect();assert.equal(s.sent[2].body.tr_key,'U000660   ');s.ack();
 s.emit('close');f.setTime(instant+65000);await f.service.collect();assert.equal(f.sockets.length,2);s=f.sockets[1];s.open();s.ack();assert.equal(s.sent[0].body.tr_key,'U000660   ');
});
test('daily flows come from the requested broker and only prices use the shared source',async t=>{
 const f=fixture(t);const d=await f.service.query({code:'005930',mode:'day'});
 assert.equal(d.points[0].individual,1);assert.equal(d.points[0].program,-40);assert.equal(d.candles[0].close,100);
 assert.ok(f.calls.some(c=>c.url.endsWith('/investor-trade-by-stock-daily')));assert.ok(f.calls.some(c=>c.url.endsWith('/program-trade-by-stock-daily')));
 await assert.rejects(f.service.query({code:'../bad',mode:'minute'}));
});
test('additional quote subscriptions share the program socket and rejection preserves the existing stream',async t=>{
 const f=fixture(t);let received=0;
 f.service.setStreams('quotes',[{tr:'H0UPCNT0',key:'0001',onData:()=>{received++;return true;}}]);
 f.service.start();await f.service.collect();const s=f.sockets[0];s.open();s.ack();
 assert.equal(s.sent[1].body.input.tr_id,'H0UPCNT0');
 s.emit('message',JSON.stringify({header:{tr_id:'H0UPCNT0',tr_key:'0001'},body:{rt_cd:'0'}}));
 s.emit('message','0|H0UPCNT0|1|data');assert.equal(received,1);assert.equal(f.sockets.length,1);
 f.service.setStreams('quotes',[{tr:'H0UPCNT0',key:'0001',onData:()=>true},{tr:'H0UPCNT0',key:'1001',onData:()=>true}]);
 s.emit('message',JSON.stringify({header:{tr_id:'H0UPCNT0',tr_key:'1001'},body:{rt_cd:'1'}}));
 assert.equal(s.readyState,1);assert.match(f.service.streamStatus('H0UPCNT0','1001').error,/REST/);
 assert.equal(f.service.streamStatus('H0UPCNT0','0001').subscribed,true);
});
test('progressive daily shares one job and exposes prices and investors while program is pending',async t=>{
 const f=fixture(t),original=f.http.get;let release;
 f.http.get=async(...args)=>{
  if(args[0].endsWith('/program-trade-by-stock-daily'))await new Promise(resolve=>{release=resolve;});
  return original(...args);
 };
 const first=await f.service.query({code:'005930',mode:'day',progressive:'1'});
 assert.equal(first.pending,true);assert.equal(first.candles[0].close,100);
 for(let i=0;i<20&&!release;i++)await new Promise(resolve=>setImmediate(resolve));
 const partial=await f.service.query({code:'005930',mode:'day',progressive:'1'});
 assert.equal(partial.points[0].foreign,2);assert.equal(partial.points[0].program,undefined);
 assert.equal(f.calls.filter(c=>c.url.endsWith('/investor-trade-by-stock-daily')).length,1);
 release();const done=await f.service.query({code:'005930',mode:'day'});
 assert.equal(done.points[0].program,-40);
});

test('KIS appkey duplicate rejection without subscription TR is surfaced and retries slowly',async t=>{
 const f=fixture(t);f.service.start();await f.service.collect();const socket=f.sockets[0];socket.open();
 socket.emit('message',JSON.stringify({header:{tr_id:'(null)'},body:{rt_cd:'9',msg1:'ALREADY IN USE appkey'}}));
 assert.match(f.service.status.error,/앱키.*중복/);assert.equal(socket.readyState,3);
 f.setTime(instant+5000);await f.service.collect();assert.equal(f.sockets.length,1);
 f.setTime(instant+61000);await f.service.collect();assert.equal(f.sockets.length,2);
 // 2026-11-09: the rejection also goes to logs/server_debug, the same reason at most once per 10 minutes.
 assert.equal(f.logs.filter(m=>/한투 실시간 연결 끊김: 한투 앱키 실시간 연결 중복/.test(m)).length,1);
 f.sockets[1].open();f.sockets[1].emit('message',JSON.stringify({header:{tr_id:'(null)'},body:{rt_cd:'9',msg1:'ALREADY IN USE appkey'}}));
 assert.equal(f.logs.filter(m=>/앱키 실시간 연결 중복/.test(m)).length,1,'repeat within 10 minutes is not logged again');
});

test('Oracle-priority setting disables local KIS socket while REST collection remains enabled',async t=>{
 const previous=process.env.KIS_STOCK_REALTIME_ENABLED;process.env.KIS_STOCK_REALTIME_ENABLED='false';
 try{const f=fixture(t);f.service.start();await f.service.collect();assert.equal(f.sockets.length,0);assert.ok(f.calls.some(c=>c.url.endsWith('investor-trend-estimate')));assert.match(f.service.status.websocket,/중지/);
  await f.service.collect();assert.deepEqual(f.logs.filter(m=>/H0UNPGM0. 꺼짐/.test(m)).length,1,'the off state is logged once');}
 finally{if(previous===undefined)delete process.env.KIS_STOCK_REALTIME_ENABLED;else process.env.KIS_STOCK_REALTIME_ENABLED=previous;}
});
test('저장 자료보다 이른 날짜 커서는 그 날짜를 빈 날로 답하고 끝난다(오늘로 바꿔 답하지 않음, 2026-11-22)',async t=>{
 const f=fixture(t);f.service.start();await f.service.collect();const s=f.sockets[0];s.open();s.ack();
 s.emit('message',frame('005930','100518','123'));f.setTime(instant+60000);f.service.flush();
 const latest=await f.service.query({code:'005930',mode:'minute'});assert.equal(latest.date,'2026-10-26');assert.equal(latest.points.length,1);
 // 과거 구간 보기(8월): 한투 저장은 10/26부터라 8/31은 빈 날이고 더 이전도 없다.
 const past=await f.service.query({code:'005930',mode:'minute',cursor:'20260831'});
 assert.equal(past.date,'2026-08-31');assert.deepEqual(past.points,[]);assert.equal(past.has_more,false);assert.equal(past.cursor,null);
 // 저장일이 있는 범위의 커서는 그대로(그날 포함).
 assert.equal((await f.service.query({code:'005930',mode:'minute',cursor:'20261027'})).date,'2026-10-26');
});

test('한투 종목수급 REST는 한 틱에 한 종목씩 돌고, 계속 저장 종목을 먼저, 한 종목은 분당 한 번만 받는다(2026-12-07)',async t=>{
 const f=fixture(t);
 const codes=['000010','000020','000030','000040','000050'];
 f.setWatch(codes.map(code=>({code,keep:code==='000040'})));
 const polled=()=>f.calls.filter(c=>c.url.endsWith('investor-trend-estimate')).map(c=>c.params.MKSC_SHRN_ISCD);
 f.service.start();
 for(let i=0;i<7;i++){await f.service.collect();}
 assert.deepEqual(polled(),['000040','000010','000020','000030','000050'],'계속 저장 먼저, 그다음 순환 순서로 한 틱에 한 종목');
 f.setTime(instant+30000);await f.service.collect();
 assert.equal(polled().length,5,'같은 분에는 다시 받지 않는다(등록이 적을 때 호출이 늘지 않음)');
 f.setTime(instant+60000);await f.service.collect();await f.service.collect();
 assert.deepEqual(polled().slice(5,7),['000040','000010'],'다음 분에는 계속 저장 먼저, 이어서 순환');
 // 09:30 전에는 호출도 순환 칸도 쓰지 않는다.
 f.setTime(Date.parse('2026-10-26T09:10:00+09:00'));const before=polled().length;await f.service.collect();
 assert.equal(polled().length,before);
 // 등록에서 빠진 종목은 더 받지 않는다.
 f.setTime(instant+120000);f.setWatch([{code:'000020'}]);await f.service.collect();await f.service.collect();
 assert.deepEqual(polled().slice(before),['000020']);
});

test('한투 외국인 · 기관은 못 받은 분을 읽을 때 직전 값으로 잇고, 받은 분과 구별하며, 첫 값 이전 · 개인 · 프로그램 · 저장 파일은 건드리지 않는다(2026-12-07)',async t=>{
 const f=fixture(t);
 const at=hhmm=>Date.parse(`2026-10-26T${hhmm}:00+09:00`);
 f.service.store.merge('005930',{t:at('10:00'),foreign:5,institution:null,foreign_at:at('10:00')+7000});
 f.service.store.merge('005930',{t:at('10:03'),foreign:7,institution:1,program:9,individual:3});
 const result=await f.service.query({code:'005930',mode:'minute',date:'2026-10-26'});
 const byMinute=Object.fromEntries(result.points.map(p=>[new Date(p.t+9*3600000).toISOString().slice(11,16),p]));
 assert.deepEqual(Object.keys(byMinute),['10:00','10:01','10:02','10:03','10:04'],'첫 값 이전은 없고, 지금 분(10:05)은 아직 받는 중이라 넣지 않는다');
 assert.equal(byMinute['10:00'].carried,undefined,'받은 분에는 표식이 없다');
 assert.equal(byMinute['10:01'].foreign,5); assert.equal(byMinute['10:01'].carried,true);
 assert.equal(byMinute['10:02'].foreign_at,at('10:00')+7000,'원래 관측 시각을 그대로 단다');
 assert.equal(byMinute['10:01'].institution,undefined,'기관은 아직 값이 없으니 잇지 않는다');
 assert.equal(byMinute['10:03'].foreign,7); assert.equal(byMinute['10:03'].carried,undefined);
 assert.equal(byMinute['10:04'].foreign,7); assert.equal(byMinute['10:04'].institution,1); assert.equal(byMinute['10:04'].carried,true);
 assert.equal(byMinute['10:04'].program,undefined,'프로그램은 잇지 않는다'); assert.equal(byMinute['10:04'].individual,undefined,'개인은 잇지 않는다');
 assert.equal(f.service.store.points('005930','2026-10-26').length,2,'저장 파일에는 받은 분만 있다');
});

test('한투 실시간 프로그램 구독은 연결 하나에 41건(연결 한도)까지이고 계속 저장 종목을 먼저 구독한다(2026-12-07)',async t=>{
 const f=fixture(t);
 const codes=Array.from({length:50},(_,i)=>String(i+1).padStart(6,'0'));
 f.setWatch(codes.map(code=>({code,keep:code==='000049'||code==='000050'})));
 f.service.start();await f.service.collect();const s=f.sockets[0];s.open();
 for(let i=0;i<60;i++){s.ack();await f.service.collect();}
 const keys=s.sent.filter(m=>m.header.tr_type==='1').map(m=>m.body.input.tr_key);
 assert.equal(keys.length,41);assert.ok(keys.includes('000049')&&keys.includes('000050'),'계속 저장 종목은 항상 구독');
 assert.equal(keys.includes('000048'),false,'한도를 넘는 일반 종목은 구독하지 않는다');
});

test('한투 실시간을 계좌마다 따로 연결해 41종목씩 나눠 구독하고, 계속 저장 종목이 먼저이며, 한 연결의 중복 거절이 다른 연결을 끊지 않는다(2026-12-07)',async t=>{
 const f=fixture(t,'kis',{realtimeAccounts:()=>[{domain:'https://broker.test',appKey:'k46',secretKey:'s46'},{domain:'https://broker.test',appKey:'k98',secretKey:'s98'}]});
 const codes=Array.from({length:99},(_,i)=>String(i+1).padStart(6,'0'));codes.splice(60,0,'005930');
 f.setWatch(codes.map(code=>({code,keep:code==='000098'||code==='000099'})));
 f.service.start();await f.service.collect();
 assert.equal(f.sockets.length,2,'계좌마다 연결 하나');
 assert.deepEqual(f.calls.filter(c=>c.url.endsWith('/Approval')).map(c=>c.body.appkey),['k46','k98'],'접속키도 계좌마다 따로 받는다');
 const [a,b]=f.sockets;a.open();b.open();
 for(let i=0;i<120;i++){a.ack();b.ack();await f.service.collect();}
 const keysOf=s=>s.sent.filter(m=>m.header.tr_type==='1').map(m=>m.body.input.tr_key);
 const first=keysOf(a),second=keysOf(b);
 assert.equal(first.length,40);assert.equal(second.length,40,'연결마다 40종목씩, 모두 80종목');
 assert.equal(first.filter(code=>second.includes(code)).length,0,'두 연결이 같은 종목을 구독하지 않는다');
 assert.ok(first.includes('000098')&&first.includes('000099'),'계속 저장 종목은 첫 연결에서 먼저');
 assert.equal(new Set([...first,...second]).size,80,'계좌가 몇 개든 실시간은 80종목까지');
 const onSecond='005930';assert.ok(second.includes(onSecond),'등록 60번째 종목은 둘째 연결 몫');
 b.emit('message',frame(onSecond,'100518','77'));
 f.setTime(instant+60000);f.service.flush();
 assert.equal((await f.service.query({code:onSecond,mode:'minute'})).points.find(p=>p.program===77)?.program,77,'둘째 연결로 받은 프로그램 값도 저장된다');
 b.emit('message',JSON.stringify({header:{tr_id:'H0UNPGM0'},body:{rt_cd:'9',msg1:'ALREADY IN USE appkey'}}));
 assert.equal(b.readyState,3,'중복 거절을 받은 연결만 닫힌다');assert.equal(a.readyState,1,'다른 계좌 연결은 그대로');
});
test('실시간 계좌가 하나면 연결 하나로 41종목까지만 구독한다',async t=>{
 const f=fixture(t,'kis',{realtimeAccounts:()=>[{domain:'https://broker.test',appKey:'k98',secretKey:'s98'}]});
 f.setWatch(Array.from({length:60},(_,i)=>({code:String(i+1).padStart(6,'0')})));
 f.service.start();await f.service.collect();assert.equal(f.sockets.length,1);
});
