const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
// Uses a running preview when its origin is given; otherwise starts the loopback preview server for this run.
async function startPreview() {
    const child = spawn(process.execPath, [path.resolve(__dirname, '../scripts/market-alert-preview.cjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
    const origin = await new Promise((resolve, reject) => {
        let text = '';
        child.stdout.on('data', chunk => { text += chunk; const match = text.match(/MARKET_ALERT_PREVIEW (http:\/\/127\.0\.0\.1:\d+)/); if (match) resolve(match[1]); });
        child.once('exit', code => reject(new Error('preview server exited ' + code)));
    });
    return { origin, stop: () => child.kill() };
}
(async () => {
    const preview = process.argv[2] ? null : await startPreview();
    const origin = process.argv[2] || preview.origin;
    assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);
    const browser = await chromium.launch({ headless:true, channel:'msedge' });
    try {
        const page = await browser.newPage({ viewport:{width:1900,height:1000} });
        const errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.goto(origin);
        // 깜박이는 동안에는 팝업이 화면을 덮고, 누르면 확인만 된다(2026-12-12 정책)
        const popup=page.locator('#marketAlertPopup');
        const unread=target=>target.waitForFunction(()=>document.documentElement.dataset.alertUnread==='true');
        const confirmed=target=>target.waitForFunction(()=>document.documentElement.dataset.alertUnread==='false');
        const replay=async()=>{await page.getByRole('button',{name:'1단계 다시 수신'}).click();await popup.waitFor();await unread(page);};
        await popup.click();await confirmed(page);
        await replay();
        const geometry=()=>page.locator('#tab_rank .panel').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height];}));
        const before=await geometry();
        await page.screenshot({path:'dev/output/market-alert-tab-stage1-unread.png'});
        await popup.click();await confirmed(page);
        await popup.waitFor({state:'detached'});
        assert.deepEqual(await geometry(),before);
        const background=target=>target.locator('#tab_rank').evaluate(n=>getComputedStyle(n).backgroundColor);
        assert.equal(await background(page),'rgb(255, 153, 153)');
        await page.screenshot({path:'dev/output/market-alert-tab-stage1-acknowledged.png'});
        // 독립창: 글자 띠 없이 배경만 깜박이고, 독립창에서 눌러도 메인까지 확인된다
        const peer=await browser.newPage({viewport:{width:1100,height:1000}});
        peer.on('pageerror',error=>errors.push(error.message));await peer.goto(origin+'/independent');
        await confirmed(peer);
        const blink=()=>peer.locator('#marketAlertTint').evaluate(n=>getComputedStyle(n).animationName);
        assert.equal(await peer.locator('.market-alert-banner,.market-alert-status').count(),0);
        await replay();await unread(peer);
        assert.equal(await blink(),'marketAlertWindowBlink');
        await peer.locator('#previewResult').click();
        await confirmed(peer);await confirmed(page);
        await popup.waitFor({state:'detached'});
        assert.equal(await blink(),'none');
        assert.equal(await peer.evaluate(()=>document.documentElement.dataset.alertColor),'red');
        await peer.screenshot({path:'dev/output/market-alert-tab-independent-stage1.png'});
        await page.getByRole('button',{name:'1단계 해제 수신'}).click();
        await page.waitForFunction(()=>document.querySelector('.market-alert-banner')?.textContent.includes('해제(10:20:00)'));
        assert.equal(await background(page),'rgb(255, 153, 153)');
        await page.screenshot({path:'dev/output/market-alert-tab-stage1-released.png'});
        await page.getByRole('button',{name:'장 종료 수신'}).click();
        await page.waitForFunction(()=>!document.querySelector('#tab_rank').dataset.alertColor);
        await peer.waitForFunction(()=>!document.documentElement.dataset.alertColor);
        // Leave the manual preview waiting for the user's own confirmation click.
        await replay();
        assert.deepEqual(errors,[]);
        console.log('PASS preview: popup and title-row stage 1, independent window blink and click-to-acknowledge, unchanged card geometry, shared light color, release time and session close; left unread for manual review');
    } finally {await browser.close();preview?.stop();}
})().catch(error=>{console.error(error);process.exitCode=1;});
