// 전고 돌파 카드의 달력 · 멀티 차트 버튼(2026-12-27).
//  - 달력: 날짜를 고르면 그날의 전고 돌파 표를 보여 준다(그날 저장본, 없으면 저장된 일봉으로 다시 계산). 오늘이면 평소 표.
//  - 멀티 차트: 이 표의 종목들을 멀티 트래킹과 같은 차트로 보는 독립창(/multi-chart.html)을 연다. 날짜는 창과 서버를 거쳐 3초마다 서로 맞춘다.
// 날짜 · 그룹 · 기간 상태는 서버 메모리(/api/breakout-view)가 하나로 들고 있고, 재시작하면 오늘로 돌아온다.
// 분봉 크기(2026-12-29): 이 카드의 분봉 목록과 멀티 차트 창의 분봉은 같은 값이다. 서버가 설정 파일(multiTracking.candle)에 저장하고, 어느 쪽에서 바꾸든 3초 안에 서로 맞춘다.
//  '거래대금 돌파'를 켠 때만 분봉 크기가 표 결과를 바꾸므로, 그때만 표를 다시 조회한다.
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const calendar = $('watchlistCalendarBtn'), input = $('watchlistDate'), chart = $('watchlistMultiChart');
    if (!calendar || !input) return;
    const candleSelect = $('watchlistCandle'), amountBox = $('watchlistAmountBreak');
    let date = '', rev = null, candle = '3';
    const CANDLES = ['1', '2', '3', '5', '10'];
    const applyCandle = value => { if (CANDLES.includes(String(value))) { candle = String(value); if (candleSelect) candleSelect.value = candle; } };
    const label = () => {
        // 날짜를 골라도 그림은 남기고 그 아래에 날짜를 작게 붙인다. 날짜는 자리를 차지하지 않아 그림 위치가 그대로다(2027-01-02, 날짜만 보이면 달력이 없어진 것처럼 보였다). 멀티 차트의 달력과 같다.
        if (date) { const day = document.createElement('span'); day.textContent = date.slice(5).replace('-', '/'); day.style.cssText = 'position:absolute;top:100%;left:50%;transform:translateX(-50%);font-size:10px;line-height:1;font-weight:600;color:#1d4ed8;white-space:nowrap'; calendar.replaceChildren('📅', day); }
        else calendar.textContent = '📅';
        calendar.style.position = 'relative';
        calendar.setAttribute('aria-label', '달력');
        calendar.title = date ? `${date}의 전고 돌파 표를 보는 중입니다. 눌러서 다른 날짜를 고르고, 달력의 오늘을 누르면 오늘 표로 돌아갑니다.` : '날짜를 골라 그날의 전고 돌파 표를 봅니다.';
        input.value = date;
        calendar.classList.toggle('active', !!date);
    };
    async function call(method, body) {
        const response = await fetch('/api/breakout-view', { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
        const value = await response.json().catch(() => ({}));
        if (!response.ok || value.success === false) throw new Error(value.error || '날짜를 바꾸지 못했습니다.');
        return value;
    }
    const refresh = () => { if (typeof window.loadWatchlistRank === 'function') void window.loadWatchlistRank(); };
    async function choose(value) {
        const next = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
        const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
        date = next && next < today ? next : ''; label();
        try { const view = await call('PUT', { date }); rev = view.rev; date = view.date; label(); }
        catch (error) { window.alert?.(error.message); }
        refresh();
    }
    // 멀티 차트 쪽에서 바뀐 날짜 · 숨김을 3초마다 받아 맞춘다
    async function poll() {
        if (document.hidden) return;
        try {
            const view = await call('GET');
            if (rev === null) { rev = view.rev; applyCandle(view.candle); if (view.date !== date) { date = view.date; label(); refresh(); } return; } // 화면을 열 때 이미 과거 날짜면 표도 그 날짜로 다시 읽는다
            if (view.rev === rev) return;
            rev = view.rev;
            const candleChanged = !!view.candle && view.candle !== candle;
            if (candleChanged) applyCandle(view.candle);
            const dateChanged = view.date !== date;
            if (dateChanged) { date = view.date; label(); }
            const hidden = view.custom?.hidden;
            if (Array.isArray(hidden) && typeof watchlistCustom !== 'undefined' && JSON.stringify(hidden) !== JSON.stringify(watchlistCustom.hidden)
                && typeof applyWatchlistCustom === 'function') applyWatchlistCustom({ ...watchlistCustom, hidden }, false);
            const candleOnly = candleChanged && !dateChanged && !amountBox?.checked; // 분봉만 바뀌고 거래대금 돌파가 꺼져 있으면 표 결과가 같다
            if (!candleOnly && (dateChanged || candleChanged || Array.isArray(hidden))) refresh();
        } catch { /* 다음 주기에 다시 */ }
    }
    const limit = () => { input.max = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }; // 달력의 '오늘'이 날이 바뀐 뒤에도 눌리게 열 때마다 다시 잡는다
    limit();
    calendar.addEventListener('click', () => { limit(); try { input.showPicker(); } catch { input.focus(); } });
    input.addEventListener('change', () => void choose(input.value));
    candleSelect?.addEventListener('change', async () => {
        const next = candleSelect.value, before = candle;
        applyCandle(next);
        try { const view = await call('PUT', { candle: next }); rev = view.rev; applyCandle(view.candle); }
        catch (error) { applyCandle(before); window.alert?.(error.message); return; }
        if (amountBox?.checked) refresh();
    });

    window.WatchlistDate = { get: () => date, candle: () => candle, mark: result => {
        const status = $('watchlistScreenStatus');
        if (!status || !date || !result) return;
        const byMinutes = !!result.meta?.amount && result.source !== 'snapshot'; // 거래대금 돌파는 일봉이 아니라 분 기록으로 다시 계산한다
        status.textContent += result.source === 'snapshot' ? ` · ${date} 저장본` : byMinutes ? ` · ${date} 분 기록 재계산` : ` · ${date} 일봉 재계산`;
        if (byMinutes) { status.title += ' 그날 저장된 표가 없어 그날의 분 기록(6개월치)으로 다시 계산했습니다. 체결강도 · 프로그램 · 시가총액은 비어 있고, 순서는 돌파한 분봉의 시각 순서입니다. 종목은 지금의 관심그룹 구성입니다.'; return; }
        status.title += result.source === 'snapshot' ? ' 그날 마지막으로 조회한 표를 저장해 둔 것입니다.' : ' 그날 저장된 표가 없어 일봉으로 다시 계산했습니다. 체결강도 · 프로그램 · 돌파 배수 · 시가총액은 저장된 값이 없어 비어 있고, 순서는 그날 거래대금 순서입니다. 종목은 지금의 관심그룹 구성입니다.';
    } };
    label(); void poll(); setInterval(poll, 3000);

    // ---- 멀티 차트 창 열기: 멀티 트래킹 버튼과 같은 두 단계 토큰(독립창 앱 marketthrough://)
    if (!chart) return;
    const platform = navigator.userAgentData?.platform || navigator.platform || '';
    if (!/Win/i.test(platform)) { chart.hidden = true; return; }
    const note = $('watchlistChartStatus');
    chart.addEventListener('click', async () => {
        chart.disabled = true; if (note) note.textContent = '멀티 차트 창 실행 중';
        try {
            const response = await fetch('/api/multi-tracking/window', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw Error(data.error || '로그인과 서버 연결을 확인하세요.');
            const mine = data.token, started = Date.now();
            location.href = 'marketthrough://open?url=' + encodeURIComponent(location.origin + '/multi-chart.html#token=' + mine);
            const check = async () => {
                try {
                    const r = await fetch('/api/multi-tracking/window-status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: mine }) });
                    if ((await r.json()).connected) { if (note) note.textContent = ''; chart.disabled = false; return; }
                } catch { /* 다시 확인 */ }
                const waited = Date.now() - started;
                if (waited >= 20000 && chart.disabled && note) {
                    note.textContent = '창이 열리지 않으면 최신 독립창 앱을 설치하세요. ';
                    const link = document.createElement('a'); link.href = '/downloads/MarketThroughSetup.exe'; link.download = 'MarketThroughSetup.exe'; link.textContent = '설치 파일 다운로드'; note.append(link); chart.disabled = false;
                }
                if (waited < 5 * 60000) setTimeout(check, waited < 20000 ? 1000 : 3000);
            };
            setTimeout(check, 1000);
        } catch (error) { if (note) note.textContent = error.message; chart.disabled = false; }
    });
})();
