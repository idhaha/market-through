(() => {
    'use strict';
    // 트레이딩 탭 "멀티 트래킹" 버튼(2026-12-08): 주문 · 수급 창처럼 데스크톱 독립창 앱(marketthrough://)으로 연다.
    // 다른 독립창 버튼처럼 Windows PC에서 보이고, 로그인한 사용자 누구나 쓴다. docs/MULTI_TRACKING_POLICY.md
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let token = '';
    document.addEventListener('DOMContentLoaded', () => {
        const controls = document.getElementById('rankIndependentControls');
        const platform = navigator.userAgentData?.platform || navigator.platform || '';
        if (!controls || !/Win/i.test(platform)) return;
        const button = document.createElement('button'), status = document.createElement('span');
        button.type = 'button'; button.className = 'btn-secondary'; button.textContent = '멀티 트래킹';
        button.title = '여러 종목의 가격 · 체결강도 · 종목수급을 한 창에서 보기'; button.dataset.independent = 'multi-tracking';
        status.setAttribute('role', 'status'); status.dataset.independent = 'multi-tracking-status';
        controls.prepend(button, status);
        const themeButton = document.getElementById('themeManageBtn'); // '테마' 버튼은 멀티 트래킹 버튼 바로 왼쪽에 둔다(2026-12-27). 이 줄이 없는 환경에서는 머리글에 그대로 남는다.
        if (themeButton) controls.insertBefore(themeButton, button);
        button.addEventListener('click', async () => {
            button.disabled = true; status.textContent = '멀티 트래킹 창 실행 중';
            try {
                const response = await post('/api/multi-tracking/window', {});
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw Error(data.error || '로그인과 서버 연결을 확인하세요.');
                token = data.token;
                location.href = 'marketthrough://open?url=' + encodeURIComponent(location.origin + '/multi-tracking.html#token=' + token);
                // 20초 안에 창이 연결되지 않으면 설치 안내를 보이되, 여는 토큰이 살아 있는 5분 동안은 계속 확인한다.
                const mine = token, started = Date.now();
                const check = async () => {
                    if (token !== mine) return;
                    try { const r = await post('/api/multi-tracking/window-status', { token: mine }); if ((await r.json()).connected) { if (token === mine) { status.textContent = ''; button.disabled = false; } return; } } catch {}
                    const waited = Date.now() - started;
                    if (waited >= 20000 && button.disabled) {
                        status.textContent = '창이 열리지 않으면 최신 독립창 앱을 설치하세요. ';
                        const link = document.createElement('a'); link.href = '/downloads/MarketThroughSetup.exe'; link.download = 'MarketThroughSetup.exe'; link.textContent = '설치 파일 다운로드'; status.append(link); button.disabled = false;
                    }
                    if (waited < 5 * 60000) setTimeout(check, waited < 20000 ? 1000 : 3000);
                };
                setTimeout(check, 1000);
            } catch (error) { status.textContent = error.message; button.disabled = false; }
        });
    });
})();
