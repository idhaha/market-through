(() => {
    'use strict';
    document.addEventListener('DOMContentLoaded', () => {
        const root = document.getElementById('tab_rank'), guide = window.marketAlertGuide;
        if (!root || !guide) return;
        root.classList.add('market-alerts');
        const info = document.createElement('span');
        info.className = 'market-alert-info'; info.append('시장경보');
        const infoIcon = document.createElement('button');
        infoIcon.type = 'button'; infoIcon.className = 'chart-info-button market-alert-info-icon'; infoIcon.textContent = 'i';
        infoIcon.setAttribute('aria-label', '시장경보'); infoIcon.setAttribute('aria-haspopup', 'dialog'); infoIcon.setAttribute('aria-controls', 'marketAlertGuide');
        info.append(infoIcon);
        const controls = document.getElementById('rankIndependentControls');
        // Keep the header order: 수급 window, VI window, market information. The note sits beside the capture button.
        if (controls) {
            const nativeButton = controls.querySelector('[data-independent="vi-status"]') || controls.querySelector('[data-independent="rank"]') || controls.querySelector('button:not(#quickNoteButton)');
            if (nativeButton) nativeButton.after(info); else controls.append(info);
        }
        else root.append(info);
        const area = document.createElement('section'); area.id = 'marketAlertArea'; area.setAttribute('aria-label', '시장경보');
        const banner = document.createElement('div'); banner.id = 'marketAlertBanner';
        const status = document.createElement('span'); status.className = 'market-alert-status'; status.setAttribute('role', 'status');
        const loadingStatus = root.querySelector('.status-info');
        {
            const separator = document.createElement('span');
            separator.className = 'status-separator';
            separator.textContent = '|';
            (loadingStatus || area).append(separator, status);
        }
        area.append(banner); area.hidden = true;
        const header = root.querySelector('header');
        const slot = root.querySelector('.header-single-line');
        // Reuse the title row. The loading/status row remains independently visible.
        if (!header || !slot) return;
        {
            const controls = slot.querySelector('.header-controls');
            slot.insertBefore(area, controls);
        }
        header.classList.add('market-alert-header'); area.classList.add('market-alert-slot'); area.tabIndex = 0;
        const dialog = document.createElement('dialog'); dialog.id = 'marketAlertGuide'; dialog.className = 'market-alert-dialog';
        dialog.setAttribute('aria-labelledby', 'marketAlertGuideTitle');
        const close = document.createElement('button'); close.type = 'button'; close.className = 'market-alert-dialog-close'; close.textContent = '닫기';
        close.addEventListener('click', () => dialog.close()); dialog.append(close);
        const title = document.createElement('h2'); title.id = 'marketAlertGuideTitle'; title.textContent = '시장경보 안내'; dialog.append(title);
        const text = (tag, value, parent) => { const node = document.createElement(tag); node.textContent = value; parent.append(node); return node; };
        text('p', '제공 자료 기준 · 표는 좌우로 스크롤할 수 있습니다.', dialog);
        for (const [name, rows, note] of [['서킷브레이커 (주식시장 전체 정지)', guide.circuit, guide.notes[0]], ['사이드카 (프로그램 매매 정지)', guide.sidecar, guide.notes[1]]]) {
            text('h3', name, dialog);
            const scroll = document.createElement('div'); scroll.className = 'market-alert-table-scroll'; dialog.append(scroll);
            const table = document.createElement('table'); scroll.append(table);
            const head = table.createTHead().insertRow(); for (const label of ['단계/시장', '조건', '조치']) text('th', label, head).scope = 'col';
            const body = table.createTBody(); for (const row of rows) { const tr = body.insertRow(); for (const key of ['stage', 'condition', 'action']) text('td', row[key], tr); }
            text('p', note, dialog).className = 'market-alert-guide-note';
        }
        text('h3', '선물 · 옵션 만기일', dialog);
        text('p', `옵션 만기일(초록): ${guide.expiry.option.condition}\n트리플 위칭 데이(보라): ${guide.expiry.witching.condition}\n당일 NXT 개장 5분 전(07:55)부터 깜박입니다(개장이 늦는 날은 그만큼 뒤).\n눌러 확인하면 그날은 연한 색이 남습니다.\n시장경보가 겹치면 시장경보 색을 먼저 보입니다.\n위클리 옵션 · 미국 만기일은 알리지 않습니다.`, dialog).className = 'market-alert-expiry-note';
        text('p', '※ 실제 경보는 LS JIF의 발동·해제 통보를 따릅니다. JIF는 이벤트 시각을 제공하지 않아 화면 시각은 한국 시간 수신시각입니다.', dialog).className = 'market-alert-guide-footnote';
        // 맨 아래에도 닫기(2026-12-19): 긴 안내를 끝까지 읽고 위로 올라가지 않아도 닫을 수 있다
        { const foot = document.createElement('div'); foot.style.cssText = 'display:flow-root;margin-top:14px'; const last = close.cloneNode(true); last.addEventListener('click', () => dialog.close()); foot.append(last); dialog.append(foot); }
        document.body.append(dialog);
        infoIcon.addEventListener('click', () => dialog.showModal());
        dialog.addEventListener('click', event => { if (event.target === dialog) { const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close(); } });
        let state, offline = false, lastSignature = '', pendingAck = false;
        window.MarketAlertWindow?.startMain({ acknowledge: async ids => { await acknowledge(ids); } }); // 팝업(2026-12-12)
        const time = value => value == null ? '-' : new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul', hour12: false, hour:'2-digit', minute:'2-digit', second:'2-digit' });
        // Expected release from the received activation time: sidecar 5 min, circuit breaker 1·2단계 20 min
        // (매매 중단 후 해제·호가접수). 3단계 ends the day, so it has no countdown.
        const holdMs = event => !event.active || event.releasedAt != null || event.occurredAt == null ? 0
            : event.kind === 'sidecar' ? 5 * 60000 : event.kind === 'circuit' && event.stage !== 3 ? 20 * 60000 : 0;
        const remaining = ms => String(Math.floor(ms / 60000)).padStart(2, '0') + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') + ':' + String(ms % 1000).padStart(3, '0');
        const countdown = () => {
            for (const node of banner.querySelectorAll('.market-alert-countdown[data-until]')) {
                const ms = Math.max(0, Math.ceil(Number(node.dataset.until) - Date.now()));
                node.textContent = ms ? '해제까지(' + remaining(ms) + ')' : '해제 수신 대기';
            }
            requestAnimationFrame(countdown);
        };
        requestAnimationFrame(countdown);
        const visible = () => (state?.events || []).filter(event => event.visible);
        async function acknowledge(ids) {
            if (!ids.length || pendingAck) return;
            pendingAck = true;
            try {
                const response = await fetch('/api/market-alerts/acknowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }), signal: AbortSignal.timeout(10000) });
                if (!response.ok) throw new Error('확인 실패');
                apply(await response.json());
            } catch { offline = true; paint(); }
            finally { pendingAck = false; }
        }
        function paint() {
            status.textContent = state ? [offline ? '서버 연결 지연 · 마지막 경보 유지' : state.connection,
                '수신 시작 ' + time(state.startedAt), state.lastReceivedAt ? '마지막 시장경보 ' + time(state.lastReceivedAt) : '시장경보 이벤트 수신 대기', state.historyWarning, state.storageError].filter(Boolean).join(' · ').replace(/JIF/g, '시장경보') : '시장경보 연결 대기';
            const events = visible(), signature = JSON.stringify(events);
            area.hidden = events.length === 0;
            header.classList.toggle('market-alert-active', events.length > 0);
            if (signature === lastSignature) return;
            lastSignature = signature;
            const unread = events.some(e => !e.acknowledged);
            const rank = guide.rank;
            const representative = [...events].sort((a, b) => rank(a) - rank(b))[0];
            root.classList.toggle('market-alert-unread', unread);
            if (representative) {
                root.dataset.alertColor = guide.color(representative);
            } else { delete root.dataset.alertColor; }
            root.style.setProperty('--alert-delay', `${-(Date.now() % 1500)}ms`);
            banner.replaceChildren();
            const compact = new Map();
            for (const event of events) {
                const key = event.market + ':' + event.kind, previous = compact.get(key);
                if (!previous || event.kind !== 'circuit' || event.stage >= previous.stage) compact.set(key, event);
            }
            const displayed = [...compact.values()];
            for (const event of displayed) {
                const description = guide.describe(event), item = document.createElement('div');
                item.className = 'market-alert-banner'; item.dataset.unread = String(!event.acknowledged);
                if (event.kind === 'expiry') {
                    text('strong', `${description.title} · ${event.date}`, item);
                    text('span', '[조건] ' + description.condition, item).className = 'market-alert-detail';
                    text('span', '[조치] ' + description.action, item).className = 'market-alert-detail';
                    item.title = item.textContent; banner.append(item); continue;
                }
                const label = `${event.market === '1' ? '코스피' : '코스닥'} ${event.kind === 'circuit' ? '서킷브레이커 ' + event.stage + '단계' : '사이드카 ' + (event.stage === 'buy' ? '매수' : '매도')}`;
                // Until the release arrives, count down to the expected release in its place.
                const strong = text('strong', `${label} · 발동(${time(event.occurredAt)})`, item), hold = holdMs(event);
                if (event.releasedAt != null) strong.append(' 해제(' + time(event.releasedAt) + ')');
                else if (hold) { strong.append(' '); const countdown = text('span', '', strong); countdown.className = 'market-alert-countdown'; countdown.dataset.until = String(event.occurredAt + hold); }
                strong.append(`${event.resumedAt != null ? ' 재개(' + time(event.resumedAt) + ')' : ''}${event.active && event.stage === 3 ? ' · 당일 시장 종료' : ''}`);
                text('span', '[조건] ' + description.condition, item).className = 'market-alert-detail';
                text('span', '[조치] ' + description.action, item).className = 'market-alert-detail';
                item.title = item.textContent.replace(/해제까지\([^)]*\)/, '해제 예정');
                banner.append(item);
            }
        }
        function apply(value) {
            if (!value || (state?.epoch === value.epoch && value.version < state.version)) return;
            state = value; offline = false; paint(); window.MarketAlertWindow?.feed(value);
        }
        root.addEventListener('click', event => {
            if (!(event.target instanceof Element)) return;
            if (event.target.closest('.panel,button,a,input,select,textarea,label,[role="button"],.market-alert-info')) return;
            void acknowledge(visible().filter(e => !e.acknowledged).map(e => e.id));
        });
        area.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault(); void acknowledge(visible().filter(e => !e.acknowledged).map(e => e.id));
        });
        window.addEventListener('market-alert-state', event => apply(event.detail));
        window.addEventListener('market-alert-offline', () => { offline = true; paint(); });
        {
            let closed = false;
            async function poll() {
                try {
                    const response = await fetch('/api/market-alerts', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
                    if (response.status === 401) {
                        state = null; lastSignature = ''; banner.replaceChildren(); area.hidden = true;
                        delete root.dataset.alertColor; root.classList.remove('market-alert-unread');
                        header.classList.remove('market-alert-active');
                        throw new Error('로그인 필요');
                    }
                    if (!response.ok) throw new Error('연결 실패');
                    apply(await response.json());
                } catch { offline = true; paint(); }
                finally { if (!closed) setTimeout(poll, 1000); }
            }
            window.addEventListener('pagehide', () => { closed = true; });
            window.addEventListener('pageshow', event => { if (event.persisted) { closed = false; void poll(); } });
            void poll();
        }
    });
})();
