'use strict';
// 멀티 트래킹 화면 PNG 저장(2026-12-12). HTS PC의 Windows 작업 스케줄러가 매일 00:30에 run.cmd로 부른다. AI 없이 돈다.
//   node capture.cjs            저장(어제가 거래일일 때만)
//   node capture.cjs --force    이미 저장된 날도 다시 저장
//   node capture.cjs --login    창을 띄워 직접 로그인(처음 한 번, 약 30일마다)
// 별도 브라우저(puppeteer)를 쓰고, 로그인 상태는 이 폴더의 profile 폴더에 저장한다. 지금 띄워 둔 브라우저에는 손대지 않는다.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = (process.env.MT_BASE || 'https://azikanbal.duckdns.org').replace(/\/$/, '');
const OUT = process.env.MT_OUT || path.resolve(__dirname, '..', '..', 'outputs', 'multi-tracking-image');
const PROFILE = path.join(__dirname, 'profile');
const LOGIN_FILE = path.join(__dirname, 'login-at.json');
const MARK = path.join(OUT, '로그인필요.txt');
const WARN_DAYS = 25, VALID_DAYS = 30, DAY = 86400000;
const args = new Set(process.argv.slice(2));

// 로그인과 저장에 같은 브라우저(설치된 크롬, 없으면 엣지)를 쓴다. 로그인 창은 자동화 도구 없이 그냥 브라우저로 열어야 구글이 막지 않는다(2026-12-12).
function findBrowser() {
    const candidates = [process.env.MT_BROWSER,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
    return candidates.find(file => file && fs.existsSync(file)) || null;
}

const kst = ms => new Date(ms + 9 * 3600000);
const dayText = ms => kst(ms).toISOString().slice(0, 10);
const stamp = () => kst(Date.now()).toISOString().replace('T', ' ').slice(0, 19);
function log(text) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.appendFileSync(path.join(OUT, 'capture.log'), `[${stamp()}] ${text}\n`, 'utf8');
    console.log(text);
}
// 거래일 판단: 00:30에는 서버가 '직전 장'(sessionDay)을 알려 준다. 어제가 직전 장이면 어제는 거래일이다(주말 · 휴장일이면 아니다).
const wasTradingYesterday = (sessionDay, now = Date.now()) => sessionDay === dayText(now - DAY);
function notify(message, login = false) {
    log('알림: ' + message);
    try {
        fs.mkdirSync(OUT, { recursive: true });
        if (login) fs.writeFileSync(MARK, `[${stamp()}] ${message}\r\n\r\n해결: 이 PC에서 scripts\\multi-tracking-image 폴더의 로그인.cmd를 실행해 로그인하세요.\r\n`, 'utf8');
        const script = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;$n=New-Object Windows.Forms.NotifyIcon;$n.Icon=[Drawing.SystemIcons]::Warning;$n.Visible=$true;$n.ShowBalloonTip(20000,'MarketThrough 멀티 트래킹 PNG',$env:MT_MSG,'Warning');Start-Sleep 22;$n.Dispose()";
        spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], { env: { ...process.env, MT_MSG: message }, detached: true, stdio: 'ignore' }).unref();
    } catch { /* 알림이 안 돼도 로그와 표시 파일은 남는다 */ }
}
const loginAge = () => { try { return (Date.now() - Date.parse(JSON.parse(fs.readFileSync(LOGIN_FILE, 'utf8')).at)) / DAY; } catch { return null; } };
const probe = page => page.evaluate(async () => {
    try { const response = await fetch('/api/multi-tracking/overview', { cache: 'no-store' }); return { status: response.status, body: response.ok ? await response.json() : null }; }
    catch (error) { return { status: 0, error: String(error) }; }
});

async function login(puppeteer) {
    const exe = findBrowser();
    if (!exe) { log('크롬 또는 엣지를 찾지 못했습니다. MT_BROWSER 환경변수에 브라우저 실행 파일 경로를 지정하세요.'); return 1; }
    console.log('열린 브라우저 창에서 MarketThrough에 로그인한 뒤, 로그인이 끝나면 그 창을 닫으세요.');
    // 자동화 흔적이 없는 보통 브라우저로 연다(puppeteer로 열면 구글이 로그인을 막는다). 로그인 상태는 profile 폴더에 저장된다.
    await new Promise(resolve => spawn(exe, [`--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', BASE + '/'], { stdio: 'ignore' }).on('exit', resolve));
    await new Promise(resolve => setTimeout(resolve, 2000));
    const browser = await puppeteer.launch({ headless: true, userDataDir: PROFILE, executablePath: exe });
    try {
        const page = await browser.newPage();
        await page.goto(BASE + '/multi-tracking.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
        const result = await probe(page);
        if (result.status === 200) {
            fs.writeFileSync(LOGIN_FILE, JSON.stringify({ at: new Date().toISOString() }), 'utf8');
            try { fs.unlinkSync(MARK); } catch { /* 없으면 그대로 */ }
            log('로그인을 확인하고 저장했습니다.'); return 0;
        }
        log(`로그인을 확인하지 못했습니다(상태 ${result.status}). 로그인을 끝낸 뒤 창을 닫으세요. 다시 로그인.cmd를 실행하세요.`); return 1;
    } finally { await browser.close().catch(() => {}); }
}

async function capture(puppeteer) {
    const age = loginAge();
    if (age != null && age >= WARN_DAYS && age < VALID_DAYS) notify(`로그인한 지 ${Math.floor(age)}일입니다. ${Math.ceil(VALID_DAYS - age)}일 안에 로그인.cmd로 다시 로그인하세요.`, true);
    const exe = findBrowser();
    const browser = await puppeteer.launch({ headless: true, userDataDir: PROFILE, ...(exe ? { executablePath: exe } : {}), defaultViewport: { width: 1900, height: 1000 } });
    try {
        const page = await browser.newPage();
        // 화면이 서버의 사용자 설정(추세 등)을 받아 적용한 뒤에 추세를 '전체'로 바꾼다(그 전에 바꾸면 설정이 늦게 와서 덮어쓴다)
        const settingsSeen = page.waitForResponse(response => response.url().includes('/api/multi-tracking/settings') && response.request().method() === 'GET', { timeout: 60000 }).catch(() => null);
        await page.goto(BASE + '/multi-tracking.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
        const info = await probe(page);
        if (info.status === 401 || info.status === 403) { notify('로그인이 풀렸습니다. 로그인.cmd로 다시 로그인하세요.', true); return 3; }
        if (info.status !== 200) { log(`서버 응답 이상(상태 ${info.status}) ${info.error || ''}`); return 4; }
        const sessionDay = info.body.sessionDay;
        if (!wasTradingYesterday(sessionDay)) { log(`저장 안 함: 어제(${dayText(Date.now() - DAY)})는 거래일이 아닙니다(직전 장 ${sessionDay}).`); return 0; }
        fs.mkdirSync(OUT, { recursive: true });
        const file = path.join(OUT, `multi-tracking-${sessionDay}.png`);
        if (fs.existsSync(file) && !args.has('--force')) { log(`저장 안 함: 이미 있습니다 ${path.basename(file)}`); return 0; }
        await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0 && typeof window.multiTrackingPrepareCapture === 'function', { timeout: 90000 });
        await settingsSeen;
        await new Promise(resolve => setTimeout(resolve, 5000)); // 자료가 들어와 그려질 때까지
        // 추세 설정은 항상 '전체'로 두고 저장한다(2026-12-22). 서버 설정은 바꾸지 않는 화면 쪽 함수를 쓴다.
        let restored = null;
        const trend = await page.evaluate(() => typeof window.multiTrackingShowAllTrend === 'function' ? window.multiTrackingShowAllTrend() : null);
        if (trend !== 'all') { log('저장 안 함: 서버 화면에 추세 \'전체\' 저장 기능이 없습니다(서버 배포 전). 추세가 켜진 그림이 저장되는 것을 막았습니다.'); return 5; }
        await new Promise(resolve => setTimeout(resolve, 2000)); // 걸러져 있던 종목 칸이 그려질 때까지
        let size = await page.evaluate(() => window.multiTrackingPrepareCapture());
        const height = Math.min(Math.max(size.height, 600), 16000);
        await page.setViewport({ width: Math.max(size.width, 1900), height });
        await new Promise(resolve => setTimeout(resolve, 2000));
        size = await page.evaluate(() => window.multiTrackingPrepareCapture()); // 크기가 바뀐 뒤 다시 그린다
        await new Promise(resolve => setTimeout(resolve, 1000));
        const temp = file + '.tmp';
        try { await page.screenshot({ path: temp, type: 'png', fullPage: true }); }
        finally { // 저장이 끝나면(실패해도) 추세를 원래 설정으로 되돌린다
            restored = await page.evaluate(() => typeof window.multiTrackingRestoreTrend === 'function' ? window.multiTrackingRestoreTrend() : null).catch(() => null);
        }
        fs.renameSync(temp, file);
        try { fs.unlinkSync(MARK); } catch { /* 없으면 그대로 */ }
        log(`저장 완료: ${path.basename(file)} (추세 전체로 저장, 저장 뒤 원래 추세 '${restored}'로 되돌림, ${size.width}x${size.height}, 칸 ${await page.evaluate(() => document.querySelectorAll('.tile').length)}개)`);
        if (size.height > 16000) log('경고: 화면이 너무 길어 16000px까지만 저장했습니다.');
        return 0;
    } finally { await browser.close().catch(() => {}); }
}

module.exports = { wasTradingYesterday, dayText };
if (require.main === module) {
    (async () => {
        const puppeteer = require('puppeteer');
        process.exitCode = args.has('--login') ? await login(puppeteer) : await capture(puppeteer);
    })().catch(error => { log('실패: ' + (error.stack || error.message)); notify('저장 중 오류가 났습니다. capture.log를 확인하세요: ' + String(error.message).slice(0, 80)); process.exitCode = 1; });
}
