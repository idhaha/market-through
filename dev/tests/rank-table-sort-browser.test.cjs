const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
// Trading tab tables sort like the VI window (desc → asc → original), keep the sort when the app re-renders,
// and the watchlist card sits in the top row, right of the 실시간 조회 순위 card (2026-12-23).
test('trading tables sort every column but 순위, keep the sort across refreshes, and the watchlist card is right of the 실시간 조회 순위 card',async()=>{
 const browser=await chromium.launch({headless:true,channel:'msedge'});
 try{
  const page=await browser.newPage({viewport:{width:1800,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const html=fs.readFileSync('public/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,'');
  await page.route('http://market-page.test/**',route=>route.fulfill({contentType:'text/html',body:html}));
  await page.goto('http://market-page.test/');
  await page.addStyleTag({content:fs.readFileSync('public/style.css','utf8')+'#loginOverlay{display:none!important}#tabContents,#tab_rank{display:block!important}'});
  // Rows as app.js renders them: 순위, 시장, 종목명, 등락률, 체결강도, 프로그램 순매수, 쏠림율, 거래대금(백만).
  const render=rows=>page.evaluate(rows=>{document.getElementById('transactionTable').tBodies[0].innerHTML=rows.map(([a,b,c,d,amount,rate])=>`<tr>${[a,b,'테마'+a,c,d,'100','+1,000',rate,amount,'1,000'].map(c=>`<td>${c}</td>`).join('')}</tr>`).join('');},rows);
  const data=[['1','K','삼성전자','+1.20%','10,439,757','38%'],['2','K','SK하이닉스','-6.96%','13,585,997','49%'],['3','Q','에코프로','+12.50%','820,000','-'],['4','K','두산에너빌리티','0.00%','1,200,500','4%']];
  await render(data);
  await page.addScriptTag({content:fs.readFileSync('public/rank-table-sort.js','utf8')});
  const names=()=>page.locator('#transactionTable tbody tr td:nth-child(4)').allTextContents();
  const icons=()=>page.evaluate(()=>[...document.querySelectorAll('#transactionTable thead th')].map(th=>th.querySelector('.rank-sort-button')?(th.querySelector('circle')?'dot':'arrows')+':'+th.getAttribute('aria-sort'):'none'));
  assert.deepEqual(await icons(),['none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none'],'순위 has no sort; all others show arrows');
  const click=name=>page.locator('#transactionTable thead').getByRole('button',{name,exact:typeof name==='string'}).click();
  await click('등락률');
  assert.deepEqual(await names(),['에코프로','삼성전자','두산에너빌리티','SK하이닉스'],'descending change rate, signed');
  assert.deepEqual(await icons(),['none','dot:none','dot:none','dot:none','arrows:descending','dot:none','dot:none','dot:none','dot:none','dot:none']);
  await click('등락률');assert.deepEqual(await names(),['SK하이닉스','두산에너빌리티','삼성전자','에코프로'],'ascending');
  await click('등락률');assert.deepEqual(await names(),['삼성전자','SK하이닉스','에코프로','두산에너빌리티'],'third click: original order');
  assert.deepEqual(await icons(),['none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none','arrows:none']);
  await click(/^거래대금/);assert.deepEqual(await names(),['SK하이닉스','삼성전자','두산에너빌리티','에코프로'],'thousands separators sort as numbers');
  // An automatic refresh rewrites the rows; the chosen sort is applied again.
  await render([...data].reverse().map(r=>r[2]==='에코프로'?[...r.slice(0,4),'99,000,000',r[5]]:r));
  await page.waitForFunction(()=>document.querySelector('#transactionTable tbody td:nth-child(4)').textContent==='에코프로');
  assert.deepEqual(await names(),['에코프로','SK하이닉스','삼성전자','두산에너빌리티']);
  await click(/^거래대금/);await click('쏠림율');assert.equal((await names()).at(-1),'에코프로','A "-" cell goes last');
  await click('종목명');await click('종목명');assert.deepEqual(await names(),['두산에너빌리티','삼성전자','에코프로','SK하이닉스'],'Korean collation ascending');
  // A message row (colspan) is left alone.
  await page.evaluate(()=>{document.getElementById('transactionTable').tBodies[0].innerHTML='<tr><td colspan="10">데이터가 없습니다.</td></tr>';});
  assert.equal(await page.locator('#transactionTable tbody tr').count(),1);
  for(const id of ['stockTable','efriendStockTable','watchlistTable'])assert.ok(await page.locator(`#${id} thead .rank-sort-button`).count()>=4,id);
  // Watchlist card: visible, in the top grid row, to the right of the 실시간 조회 순위 card and as wide as it.
  const card=await page.evaluate(()=>{const p=document.getElementById('watchlistRankPanel'),q=document.getElementById('stockTable').closest('.panel'),charts=document.querySelector('#tab_rank .rank-chart-row'),a=p.getBoundingClientRect(),b=q.getBoundingClientRect();
   return {visible:getComputedStyle(p).display!=='none'&&a.height>0,inTab:!!p.closest('#tab_rank'),sameRow:Math.abs(a.top-b.top)<2,rightOf:a.left>=b.right,sameWidth:Math.abs(a.width-b.width)<2,aboveCharts:a.bottom<=charts.getBoundingClientRect().top};});
  assert.deepEqual(card,{visible:true,inTab:true,sameRow:true,rightOf:true,sameWidth:true,aboveCharts:true});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('돌파 배수(“3.47배”) 칸은 글자가 아니라 숫자 순서로 정렬되고 -는 뒤에 온다',async()=>{
 const browser=await chromium.launch({headless:true,channel:'msedge'});
 try{
  const page=await browser.newPage();
  await page.setContent('<table id="watchlistTable"><thead><tr><th>순위</th><th>돌파<br>배수</th></tr></thead><tbody>'+['2.00배','10.20배','-','1.05배'].map((v,i)=>'<tr><td>'+(i+1)+'</td><td>'+v+'</td></tr>').join('')+'</tbody></table>');
  await page.route('**/api/table-sort',route=>route.fulfill({contentType:'application/json',body:'{}'}));
  await page.addScriptTag({content:fs.readFileSync('public/rank-table-sort.js','utf8')});
  const values=()=>page.locator('tbody td:nth-child(2)').allTextContents();
  await page.locator('.rank-sort-button').click();assert.deepEqual(await values(),['10.20배','2.00배','1.05배','-']);
  await page.locator('.rank-sort-button').click();assert.deepEqual(await values(),['1.05배','2.00배','10.20배','-']);
 }finally{await browser.close();}
});
