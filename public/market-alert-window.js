/* 독립창(수급 · VI · 주문 · 멀티 트래킹 · 노트)의 시장경보(2026-12-12)
   - 글자 띠는 두지 않고 창 배경만 메인 창과 같은 색으로 깜박인다(안 읽음). 확인 뒤나 해제 뒤에도 메인이 색을 거둘 때까지 같은 색을 유지한다.
   - 어느 창이든 눌러서 확인하면 메인 창에서 누른 것과 같이 서버에 확인을 보낸다(/api/market-alerts/acknowledge).
   - 새 경보가 읽지 않은 채 오면 앱(IndependentWindow.cs)에 팝업을 요청한다(모니터마다 하나). 앱이 아니면 아무 일도 없다.
   start({ headers }): 창 토큰 머리글을 돌려주는 함수(null이면 아직 연결 전). start({ relay: true }): 수급창처럼 다른 연결로 상태가 오는 경우(market-alert-state 이벤트 · market-alert-ack 이벤트). */
(() => {
    'use strict';
    if (window.MarketAlertWindow) return;
    const style = document.createElement('style');
    style.textContent = `#marketAlertTint{position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:none;opacity:.32;background:var(--alert-bright,#fff)}
html[data-alert-color="red"]{--alert-dark:#c90000;--alert-bright:#ff9999}html[data-alert-color="orange"]{--alert-dark:#f97316;--alert-bright:#ffedd5}html[data-alert-color="blue"]{--alert-dark:#2563eb;--alert-bright:#dbeafe}html[data-alert-color="green"]{--alert-dark:#15803d;--alert-bright:#dcfce7}html[data-alert-color="violet"]{--alert-dark:#7c3aed;--alert-bright:#ede9fe}
html[data-alert-color] #marketAlertTint{display:block}
html[data-alert-unread="true"] #marketAlertTint{animation:marketAlertWindowBlink 1.5s ease-in-out infinite;animation-delay:var(--alert-delay,0s)}
@keyframes marketAlertWindowBlink{0%,100%{background:var(--alert-dark)}50%{background:var(--alert-bright)}}
@media (prefers-reduced-motion:reduce){html[data-alert-unread="true"] #marketAlertTint{animation:none}}`;
    document.head.append(style);
    const tint = document.createElement('div'); tint.id = 'marketAlertTint'; tint.setAttribute('aria-hidden', 'true');
    if (document.body) document.body.append(tint); else document.addEventListener('DOMContentLoaded', () => document.body.append(tint));
    const root = document.documentElement;
    let state = null, headers = null, relay = false, pending = false, signature = '', popupId = '', mainAck = null;
    const visible = () => (state?.events || []).filter(event => event.visible);
    const unreadIds = () => visible().filter(event => !event.acknowledged).map(event => event.id);
    const rank = e => window.marketAlertGuide.rank(e);
    const time = value => value == null ? '' : new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const holdMs = event => !event.active || event.releasedAt != null || event.occurredAt == null ? 0 : event.kind === 'sidecar' ? 5 * 60000 : event.kind === 'circuit' && event.stage !== 3 ? 20 * 60000 : 0;
    const post = message => { try { window.chrome?.webview?.postMessage(message); } catch { /* 앱이 아니면 없음 */ } };
    function popupOf(event) {
        if (event.kind === 'expiry') {
            const info = window.marketAlertGuide.describe(event);
            return { id: event.id, color: info.color, header: '⚠ 만기일 알림 · ' + event.date, title: info.title, at: event.date, until: 0, condition: info.condition, action: info.action, final: false };
        }
        const description = window.marketAlertGuide?.describe?.(event) || { condition: '', action: '' }, market = event.market === '1' ? '코스피' : '코스닥';
        const title = event.kind === 'circuit' ? `${market} 서킷브레이커 ${event.stage}단계` : `${market} 사이드카 ${event.stage === 'buy' ? '매수' : '매도'}`;
        const hold = holdMs(event);
        return { id: event.id, color: window.marketAlertGuide.color(event), header: '⚠ 시장경보 · ' + time(event.occurredAt) + ' 발동', title, at: time(event.occurredAt), until: hold ? event.occurredAt + hold : 0,
            condition: description.condition, action: description.action, final: event.active && event.stage === 3 };
    }
    function paint() {
        const list = visible(), unread = list.some(event => !event.acknowledged), key = JSON.stringify(list);
        if (key === signature) return;
        signature = key;
        const representative = [...list].sort((a, b) => rank(a) - rank(b))[0];
        if (representative) {
            root.dataset.alertColor = window.marketAlertGuide.color(representative);
            root.dataset.alertUnread = String(unread);
            root.style.setProperty('--alert-delay', `${-(Date.now() % 1500)}ms`);
        } else { delete root.dataset.alertColor; delete root.dataset.alertUnread; }
        // 팝업: 읽지 않은 경보가 새로 생겼을 때 한 번. 모두 확인되면 닫는다.
        const target = [...list.filter(event => !event.acknowledged)].sort((a, b) => rank(a) - rank(b))[0];
        if (target && target.id !== popupId) { popupId = target.id; if (mainAck) showOverlay(popupOf(target)); else post('alert-popup:' + JSON.stringify(popupOf(target))); }
        else if (!target && popupId) { popupId = ''; if (mainAck) hideOverlay(); else post('alert-popup-close'); }
    }
    // 메인 화면(브라우저)의 팝업(2026-12-12): 독립창 앱이 없어도 뜨도록 화면 안에 크게 띄운다. 브라우저는 모니터 정중앙에 창을 둘 수 없어, 브라우저 창 가운데에 뜬다.
    let overlay = null, overlayTimer = 0;
    function showOverlay(info) {
        hideOverlay();
        const accent = { red: '#c90000', blue: '#2563eb', green: '#15803d', violet: '#7c3aed' }[info.color] || '#f97316';
        overlay = document.createElement('div'); overlay.id = 'marketAlertPopup'; overlay.setAttribute('role', 'alertdialog');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.82);cursor:pointer;font-family:inherit';
        const card = document.createElement('div');
        card.style.cssText = `width:min(1100px,86vw);background:#fff;border:6px solid ${accent};border-radius:14px;overflow:hidden;text-align:center;color:#1e293b`;
        const add = (css, text) => { const node = document.createElement('div'); node.style.cssText = css; node.textContent = text; card.append(node); return node; };
        add(`background:${accent};color:#fff;font-weight:700;font-size:clamp(16px,2vw,26px);padding:14px 24px;text-align:left`, info.header);
        add(`color:${accent};font-weight:800;font-size:clamp(26px,5vw,64px);padding:28px 16px 6px`, info.title);
        const count = add('font-weight:700;font-size:clamp(18px,3vw,38px);padding:6px 16px 14px;font-family:Consolas,monospace;color:#0f172a', info.final ? '당일 시장 종료' : '');
        add('font-size:clamp(14px,1.8vw,22px);padding:6px 32px;text-align:left', '[조건] ' + info.condition);
        add('font-size:clamp(14px,1.8vw,22px);padding:6px 32px 22px;text-align:left', '[조치] ' + info.action);
        add('background:#f1f5f9;color:#475569;font-size:clamp(12px,1.4vw,17px);padding:10px', '아무 곳이나 눌러 확인(모든 창의 깜박임이 멈춥니다)');
        const tick = () => { if (!info.until) return; const ms = info.until - Date.now(); count.textContent = ms > 0 ? '해제까지(' + String(Math.floor(ms / 60000)).padStart(2, '0') + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') + ':' + String(ms % 1000).padStart(3, '0') + ')' : '해제 수신 대기'; };
        tick(); overlayTimer = setInterval(tick, 50);
        overlay.append(card); 
        document.body.append(overlay);
    }
    function hideOverlay() { clearInterval(overlayTimer); overlay?.remove(); overlay = null; }
    function apply(value) {
        if (!value || (state?.epoch === value.epoch && value.version < state.version)) return;
        state = value; paint();
    }
    async function acknowledgeAll() {
        const ids = unreadIds();
        if (!ids.length || pending) return;
        pending = true;
        try {
            if (mainAck) await mainAck(ids);
            else if (relay) window.dispatchEvent(new CustomEvent('market-alert-ack', { detail: ids }));
            else {
                const head = headers?.();
                if (!head) return;
                const response = await fetch('/api/market-alerts/acknowledge', { method: 'POST', headers: { 'Content-Type': 'application/json', ...head }, body: JSON.stringify({ ids }), signal: AbortSignal.timeout(10000) });
                if (response.ok) apply(await response.json());
            }
            // 눌렀으니 이 창은 바로 멈춘다(서버 응답이 늦어도)
            if (state) { state = { ...state, events: state.events.map(event => ids.includes(event.id) ? { ...event, acknowledged: true } : event)}; signature = ''; paint(); }
        } catch { /* 다음 조회에서 다시 맞춘다 */ }
        finally { pending = false; }
    }
    async function poll() {
        try {
            const head = headers?.();
            if (head) {
                const response = await fetch('/api/market-alerts', { cache: 'no-store', headers: head, signal: AbortSignal.timeout(10000) });
                if (response.ok) apply(await response.json());
            }
        } catch { /* 연결이 끊겨도 마지막 상태를 유지한다 */ }
        finally { setTimeout(poll, 1000); }
    }
    // 앱의 팝업을 눌러도 같은 확인으로 처리한다
    // 깜박이는 동안(안 읽은 경보가 있을 때)은 단추 · 입력칸을 포함해 어디를 눌러도 확인만 하고, 누른 것의 원래 동작은 일어나지 않게 막는다.
    // 확인된 뒤에는 원래대로 동작한다. 메인 화면도 같다.
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchend']) {
        document.addEventListener(type, event => {
            if (!unreadIds().length || event.target?.closest?.('#marketAlertPopup')) { if (type === 'click' && unreadIds().length) void acknowledgeAll(); return; }
            event.preventDefault(); event.stopImmediatePropagation();
            if (type === 'click') void acknowledgeAll();
        }, { capture: true, passive: false });
    }
    window.MarketAlertWindow = {
        start(options = {}) {
            if (options.relay) { relay = true; window.addEventListener('market-alert-state', event => apply(event.detail)); apply(window.lastMarketAlertState); }
            else if (typeof options.headers === 'function') { headers = options.headers; void poll(); }
        },
        // 메인 화면: market-alerts.js가 상태를 넘기고(feed) 확인은 자기 함수로 보낸다
        startMain(options) { mainAck = options.acknowledge; },
        feed: apply,
        acknowledgeAll,
        state: () => state
    };
})();
