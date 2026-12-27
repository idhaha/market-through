(() => {
    'use strict';
    // 주문 창 (2026-11-19 대주 StopLoss → 2026-11-29 '주문' 창, 현물 · 대주 탭 → 2026-12-05 '잔고' 탭 하나에 현물 · 대주 · 신용을 한 표로). 서버: short-stoploss-service.js(side short · spot), 정책: docs/KIWOOM_SHORT_STOPLOSS.md
    // 잔고 · 감시 목록은 현물과 대주를 함께 보여 주고(대주 행은 옅은 파랑, 신용(융자) 행은 옅은 빨강), 설정란은 고른 행의 방향(side)을 따른다.
    // 현물: 손절 ≦ · 목표가 ≧ · 트레일링 종가 ≦ 이평 · −틱 · 하한가. 대주: 그 반대. 서버는 방향마다 따로라 /state 등을 두 번 읽어 합친다.
    // 방향이 다른 고정 문구는 HTML의 sd-short · sd-spot 중 설정란 방향 것만 보인다(body.side-spot). 처음에는 마지막에 고른 방향(이 PC에 저장).
    const $ = id => document.getElementById(id);
    const fmt = n => Number(n || 0).toLocaleString('ko-KR');
    // ETF 호가단위는 2,000원 미만 1원 · 이상 5원(서버 short-stoploss-service.js와 같은 규칙)
    const tick = (p, etf) => etf ? (p < 2000 ? 1 : 5) : p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000;
    const floorTick = (p, etf) => Math.floor(p / tick(p, etf)) * tick(p, etf);
    const ceilTick = (p, etf) => { const t = tick(p, etf), c = Math.ceil(p / t) * t; return tick(c, etf) === t ? c : Math.ceil(p / tick(c, etf)) * tick(c, etf); };
    // 청산 조건(2026-11-28, 서버 short-stoploss-service.js와 같은 규칙): 손절 · 익절 목표가 · 익절 트레일링. 예전 건은 손절 · 원만 켠 건
    const stopActive = w => w.stopOn !== false && w.trigger > 0;
    const targetActive = w => !!(w.profitOn && w.targetOn && w.target > 0);
    const trailActive = w => !!(w.profitOn && w.trailOn && w.trailMin > 0 && w.trailMa > 0);
    const pctNum = s => { const v = Math.abs(Number(String(s ?? '').normalize('NFKC').replace(/[^0-9.]/g, ''))); return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0; };
    // 한 호가 위 · 아래(2026-11-23): 가격대 경계에서는 단위가 바뀐다(1,999 ↑ 2,000 ↑ 2,005 / 5,000 ↓ 4,995). 호가 단위에 안 맞는 값은 먼저 맞는 호가로 간다
    const tickUp = (p, etf) => { const a = floorTick(p, etf); return a + tick(a, etf); };
    const tickDown = (p, etf) => { const a = floorTick(p, etf); return Math.max(1, a < p ? a : p - tick(p - 1, etf)); };
    // 숫자 읽기: 한글 입력기 전각 모드로 친 숫자(７３５０)도 받는다. 예전에는 칸에 숫자가 보여도 0으로 읽혀 조건 추가가 꺼지고 추격 한도가 "-원"이었다
    const num = s => Number(String(s ?? '').normalize('NFKC').replace(/[^0-9]/g, ''));
    const el = (tag, props = {}, ...children) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v); } for (const c of children.flat()) if (c != null) n.append(c instanceof Node ? c : String(c)); return n; };
    const badges = nxt => el('span', { class: 'ex', 'aria-label': nxt ? 'KRX · NXT 거래' : 'KRX만 거래' }, el('span', { class: 'pill krx' }, 'KRX'), el('span', { class: 'pill ' + (nxt ? 'nxt' : 'none') }, 'NXT'));
    const ACTIVE = ['발동', '주문접수', '정정중', '미체결', '진입 중'];
    const isOn = w => w.status === '감시중' || w.status === '진입 대기', isToggle = w => ['감시중', '중지', '진입 대기'].includes(w.status);
    const short = d => d ? String(d).slice(2) : '-'; // 표에서는 연도 두 자리(26-11-24): 열 너비를 고정해 두기 위해
    // side: 설정란(고른 행)의 방향. 표의 행마다 방향은 x.side. filter: 표에 보일 방향(전체 · 현물 · 대주, 이 PC에 저장)
    let side = 'spot', filter = 'all'; try { if (localStorage.getItem('order-tab') === 'short') side = 'short'; const f = localStorage.getItem('order-filter'); if (f === 'spot' || f === 'short') filter = f; } catch {}
    const SIDES = ['spot', 'short'];
    const SPOT = () => side === 'spot';
    const isSpot = x => (x?.side || side) === 'spot'; // 행(잔고 · 감시 건)의 방향, 없으면 설정란 방향
    const ACT = () => SPOT() ? '매도' : '대주상환';
    // 현물 보유 종류 꼬리표: 현금 · 융자(대주 탭은 '대주')
    const kindTag = x => isSpot(x) ? el('span', { class: 'kind' + (x?.kind === 'loan' ? ' loan' : ''), title: x?.kind === 'loan' ? '신용매수(융자) 보유분' : '현금 보유분(미수 포함)' }, x?.kind === 'loan' ? '융자' : '현금') : el('span', { class: 'dae' }, '대주');

    // 종목명 앞 표시(HTS와 같게): 대주는 '/', 신용(융자)은 '*'. 키움이 이미 붙여 준 이름은 그대로
    const dispName = x => { const n = String(x?.name || ''); return x?.side === 'short' ? (n.startsWith('/') ? n : '/' + n) : x?.kind === 'loan' ? (n.startsWith('*') ? n : '*' + n) : n; };
    const rowClass = x => x?.side === 'short' ? ' r-short' : x?.kind === 'loan' ? ' r-loan' : '';
    let state = null, states = { spot: null, short: null }, enTarget = null, offset = 0, selectedLot = '', selectedWatch = '', calendar = {}, calView = null, busy = false;
    // 독립창 앱으로 열면 주소의 #token=...은 '여는 토큰'(5분 안에 한 번만 쓸 수 있음)이다. 이것을 곧바로 '창 토큰'으로 바꿔 받아
    // 창 안(sessionStorage)에만 두고 X-SS-Token으로 보낸다. 앱 실행 인자에 남은 여는 토큰은 바꾸는 순간 쓸 수 없게 된다(short-stoploss-window.js)
    let token = sessionStorage.getItem('short-stoploss-token') || '', linkError = '';
    window.MarketAlertWindow?.start({ headers: () => token ? { 'X-SS-Token': token } : null }); // 시장경보(2026-12-12)
    // 바꿔 받기에 실패해도 이미 쓰던 창 토큰이 있으면 그대로 쓴다(그 토큰도 끝났으면 다음 조회에서 401 안내가 뜬다)
    async function exchange(launch) {
        let error = '';
        try {
            const r = await fetch('/api/short-stoploss/window-exchange', { method: 'POST', headers: { 'X-SS-Launch': launch } });
            const data = await r.json().catch(() => ({}));
            if (r.ok) { token = data.token; linkError = ''; sessionStorage.setItem('short-stoploss-token', token); return; }
            error = data.error || '주문창 연결에 실패했습니다. 메인 화면에서 주문 버튼을 다시 누르세요.';
        } catch { error = '서버에 연결하지 못했습니다. 메인 화면에서 주문 버튼을 다시 누르세요.'; }
        if (token) setTimeout(() => say(error)); else linkError = error;
    }
    const launch = new URLSearchParams(location.hash.slice(1)).get('token');
    if (launch) history.replaceState(null, '', location.pathname);
    let ready = launch ? exchange(launch) : Promise.resolve();
    const auth = () => token ? { 'X-SS-Token': token } : {};
    // 대주창이 이미 열려 있을 때 메인 화면 버튼을 다시 누르면 앱이 새 여는 토큰을 넘긴다(서버 재시작 뒤 이어 쓰기)
    window.refreshNativeShortStopLossCredentials = next => { if ($('topmost')?.checked) window.chrome?.webview?.postMessage('topmost:true'); /* 앱이 다시 열면서 항상 위를 끄므로 체크 상태대로 되돌린다 */ ready = exchange(next); ready.then(() => { if (!linkError) { $('message').hidden = true; loadCalendar(); } loop(); }); };
    async function api(method, url, body, forSide = side) {
        await ready;
        if (linkError) throw Error(linkError);
        const r = await fetch('/api/short-stoploss' + (forSide === 'spot' ? '/spot' : '') + url, { method, headers: { 'Content-Type': 'application/json', ...auth() }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
        const data = await r.json().catch(() => ({}));
        if (r.status === 401) throw Error(token ? (data.error || '주문창 연결이 끝났습니다. 메인 화면에서 주문 버튼을 다시 누르세요.') : '로그인이 필요합니다. 메인 화면에서 로그인한 뒤 다시 여세요.');
        if (!r.ok) throw Error(data.error || '서버 오류');
        return data;
    }
    // 안내 문구: 전체 중지 띠와 같은 자리에 겹쳐 띄우고, 사용자가 "확인"을 눌러야 없어진다(창 크기 · 배치에 영향 없음).
    const say = text => { if (!text) return; $('messageText').textContent = text; $('message').hidden = false; };
    $('messageOk').addEventListener('click', () => { $('message').hidden = true; $('messageText').textContent = ''; });

    // ---- 드롭다운(큰 값이 위) ----
    for (let i = 10; i >= 1; i--) $('ticks').append(el('option', { value: i, selected: i === 10 }, `+${i}틱`));
    for (let i = 10; i >= 1; i--) $('chasePct').append(el('option', { value: i, selected: i === 10 }, `+${i}%`));
    // 틱 · 추격 한도 글자: 대주 +, 현물 −(값은 같음)
    const signLabels = () => { const g = SPOT() ? '-' : '+'; for (const o of $('ticks').options) o.textContent = `${g}${o.value}틱`; for (const o of $('chasePct').options) o.textContent = `${g}${o.value}%`; };
    // 100%-1주(값 −1, 2026-11-27 사용자 요청): 100% 바로 아래 한 칸이고 기본값. 나머지는 10% 단위
    for (const i of [60, 30, 15, 10, 5, 3, 1]) $('trailMin').append(el('option', { value: i, selected: i === 15 }, String(i)));
    for (const i of [60, 20, 10, 5, 3]) $('trailMa').append(el('option', { value: i, selected: i === 10 }, String(i)));
    for (const i of [100, -1, 90, 80, 70, 60, 50, 40, 30, 20, 10]) $('qtyPct').append(el('option', { value: i, selected: i === -1 }, pctLabel(i)));

    // ---- 렌더링 ----
    const serverNow = () => Date.now() + offset;
    const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
    function renderTop() {
        // 한 계좌라도 켜져 있으면 켜짐(2026-11-26). 꺼진 계좌가 섞이면 풍선에 그 계좌를 적는다. 현물 · 대주는 스위치가 따로라(서버 설정 SPOT_STOPLOSS · SHORT_STOPLOSS) 한쪽만 켜졌으면 어느 쪽인지 적는다(2026-12-05)
        const offAccts = [...new Set(SIDES.flatMap(s => (states[s]?.accounts || []).filter(a => a.enabled === false).map(a => a.account)))];
        const on = SIDES.filter(s => states[s]?.enabled), off = SIDES.filter(s => !states[s]?.enabled), NAME = { spot: '현물', short: '대주' };
        $('autoState').textContent = !on.length ? '자동 주문 off' : off.length ? `자동 주문 on(${on.map(s => NAME[s]).join(' · ')}만)` : offAccts.length ? '자동 주문 on(일부 계좌)' : '자동 주문 on';
        $('autoState').className = 'ss-pill ' + (on.length ? 'on' : 'off');
        const entryOff = states.spot && states.spot.entryEnabled === false ? '진입 주문 off(서버 설정 ENTRY_ORDER=on으로 켭니다): 진입 건은 등록만 되고 매수 주문은 나가지 않습니다. ' : '';
        $('autoState').title = entryOff + (off.length ? `자동 주문이 꺼진 쪽: ${off.map(s => NAME[s]).join(' · ')}(서버 설정 ${off.map(s => s === 'spot' ? 'SPOT_STOPLOSS' : 'SHORT_STOPLOSS').join(' · ')}=on으로 켭니다, 현물 · 대주 따로). 꺼진 쪽은 장 시간과 관계없이 주문을 내지 않습니다.` + (offAccts.length ? ' 꺼진 계좌: ' + offAccts.join(', ') : '') : offAccts.length ? '자동 주문 꺼진 계좌: ' + offAccts.join(', ') : '');
        $('segment').textContent = state.segment ? state.segment.label : '장 시작 전';
        // 실시간 연결은 계좌마다 따로 보인다(2026-11-21): 기본 계좌는 VI 모니터와 공용 연결, 추가 계좌는 그 계좌 앱키의 연결
        const rts = (state.accounts?.length ? state.accounts : [{ account: state.account, realtime: state.realtime }]).filter(a => a.realtime), box = $('rtStates');
        const pills = rts.map(a => { const r = a.realtime, name = multi() ? acctShort(a) + ' ' : ''; return el('span', { class: 'ss-pill ' + (r.connected ? 'on' : 'off'), title: `계좌 ${acct8(a.account) || ''} 키움 웹소켓: ${r.state || ''}${r.connected ? '' : ' · 끊긴 동안은 1초 조회로 감시'}` }, name + (r.connected ? '실시간 on' : '실시간 off')); });
        const sig = pills.map(p => p.className + p.textContent + p.title).join('|'); if (box.dataset.sig !== sig) { box.textContent = ''; box.append(...pills); box.dataset.sig = sig; }
        // 정규장(09:00~15:20) · 애프터마켓(16:00~20:00)은 NXT 거래 종목이면 SOR, 아니면 KRX(2026-11-20 · 11-24). 고른 종목이 없으면 둘 다 보여 준다
        const seg = state.segment, pick = currentLot();
        const nxtOnly = seg?.ex === 'NXT' && pick && !pick.nxt;
        $('exNow').textContent = '지금: ' + (seg?.dual ? (pick ? (pick.nxt ? 'SOR' : 'KRX(NXT 비대상)') : 'SOR · NXT 비대상은 KRX') : nxtOnly ? '주문 안 함(NXT 비대상)' : seg?.ex ? seg.ex + (seg.id === 'NXT_SINGLE' ? '(미리 접수 · 15:40 체결)' : '') : (seg ? '보류' : '주문 안 함'));
        const halted = SIDES.filter(s => states[s]?.halted);
        $('haltBanner').hidden = !halted.length;
        $('haltText').textContent = halted.length ? '전체 감시 중지: ' + halted.map(s => (halted.length > 1 ? NAME[s] + ' ' : '') + states[s].haltedReason).join(' / ') : '';
        renderAccounts();
        // 계좌 미수금(현물만, 2026-11-29, 2026-12-18 사용자 요청으로 당일 · D+1 · D+2 금액을 보인다). 종목별 미수는 키움이 주지 않는다. 당일 = kt00005 현금미수금, D+1 · D+2 = 예수금이 마이너스인 만큼
        const unclList = filter === 'short' ? [] : accounts().filter(a => (a.uncl > 0 || a.unclD1 > 0 || a.unclD2 > 0) && (!acctFilter || a.id === acctFilter));
        const unclSig = unclList.map(a => [a.account, a.uncl, a.unclD1, a.unclD2].join(':')).join('|');
        if ($('unclTags').dataset.sig !== unclSig) { $('unclTags').textContent = ''; for (const a of unclList) {
            const tip = '키움 kt00005 기준. 당일 = 현금미수금, D+1 · D+2 = 예수금이 마이너스인 금액입니다(종목별로는 알 수 없음)';
            $('unclTags').append(el('span', { class: 'uncl-acct', title: tip }, el('span', { class: 'kind mi' }, acct8(a.account)),
                ...[['당일 미수금', a.uncl], ['D+1 미수금', a.unclD1], ['D+2 미수금', a.unclD2]].flatMap(([name, v], i) => [el('span', { class: 'kind mi' }, name), ' ' + krwUnit(v) + (i < 2 ? ',' : '')])));
        } $('unclTags').dataset.sig = unclSig; }
        $('lotsAt').textContent = state.lotsError ? '잔고 조회 실패: ' + state.lotsError : state.lotsAt ? new Date(state.lotsAt + 9 * 3600000).toISOString().slice(11, 19) + ' 조회' : '';
    }
    // 계좌(2026-11-21): 잔고 · 감시 건은 저마다 자기 계좌로 조회 · 주문한다. 계좌가 둘 이상이면 종목 코드 옆에 계좌번호 뒤 4자리를 붙이고,
    // 계좌 고르기로 한 계좌만 볼 수 있다(전체가 기본, 이 PC에 기억). 고르기는 보기만 바꾸고 감시 · 주문에는 영향이 없다.
    let acctFilter = ''; try { acctFilter = localStorage.getItem('short-stoploss-acct') || ''; } catch {}
    const accounts = () => state?.accounts || [];
    const multi = () => accounts().length > 1;
    const acctShort = x => acct8(x?.account || x?.acct || ''); // 계좌번호는 어디서나 앞 8자리(3699-5772-11 → 3699-5772, 2026-12-06 사용자 요청): 위쪽 실시간 표시도 같음
    const acct8 = a => { const d = String(a || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(0, 4) + '-' + d.slice(4, 8) : String(a || ''); }; // 앞 8자리(3699-5772-11 → 3699-5772, 2026-11-24)
    // 계좌는 표의 종목명 아래 줄, 종목 코드 오른쪽에 앞 8자리로(2026-11-24 사용자 결정, 계좌가 하나뿐이어도 보인다)
    // 계좌마다 바탕색을 달리한다(2026-12-08 사용자 요청). 색은 서버가 주는 계좌 순서를 따른다(행 배경의 대주 파랑 · 신용 빨강과 겹치지 않는 색).
    // 금액 표기(2026-12-18 사용자 요청): 1억 미만은 소수 첫째 자리 만원(35,057,181 → 3,505.7 만원), 1억 이상은 억(12.3 억원), 1조 이상은 조 단위. 0은 0원
    const krwUnit = n => { n = Math.abs(Number(n) || 0); if (!n) return '0원'; const [d, u] = n >= 1e12 ? [1e12, '조'] : n >= 1e8 ? [1e8, '억'] : [1e4, '만']; return (Math.floor(n / d * 10) / 10).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' ' + u + '원'; };
    const acctColor = x => { const i = accounts().findIndex(a => x.acct ? a.id === x.acct : acct8(a.account) === acct8(x.account)); return 'acct-c' + (Math.max(0, i) % 3); };
    const acctTag = x => { const a = x.account || x.acct || state?.account; return a ? el('span', { class: 'acct-tag ' + acctColor(x), title: '계좌 ' + acct8(a) }, acct8(a)) : ''; };
    const shown = list => list.filter(x => (!acctFilter || x.acct === acctFilter) && (filter === 'all' || x.side === filter));
    function renderAccounts() {
        const sel = $('acct'), list = accounts();
        if (acctFilter && !list.some(a => a.id === acctFilter)) acctFilter = '';
        const opts = list.length > 1 ? [['', '전체 계좌'], ...list.map(a => [a.id, acct8(a.account)])] : [[list[0]?.id ?? '', acct8(list[0]?.account || state.account) || '계좌 확인 중']];
        const sig = JSON.stringify(opts);
        if (sel.dataset.sig !== sig) { sel.textContent = ''; for (const [v, t] of opts) sel.append(el('option', { value: v }, t)); sel.dataset.sig = sig; }
        sel.value = list.length > 1 ? acctFilter : opts[0][0]; sel.disabled = list.length < 2;
    }
    $('acct').addEventListener('change', () => {
        acctFilter = $('acct').value; try { localStorage.setItem('short-stoploss-acct', acctFilter); } catch {}
        const lot = currentLot(); if (acctFilter && lot && lot.acct && lot.acct !== acctFilter) { selectedLot = ''; selectedWatch = ''; fillLotInfo(null); $('formMode').textContent = '잔고에서 행을 고르세요'; }
        renderAll(); updateForm();
    });
    // ---- 열 정렬(2026-11-29 사용자 요청): 거래대금 상위 표(rank-table-sort.js)와 같은 화살표 · 점 · 순서 ----
    // 머리글을 누르면 내림차순 → 오름차순 → 원래(서버) 순서. 아무 열도 고르지 않았으면 모든 열에 화살표, 고르면 다른 열은 점.
    // 표를 2초마다 새로 그리므로 DOM이 아니라 그리기 전 자료를 정렬한다. 값이 없는 행('-')은 늘 맨 아래.
    const SORT_ARROWS = '<svg viewBox="0 0 10 14"><path class="v" d="M5 2V12"/><path class="u" d="M3.2 3.6L5 1.6L6.8 3.6"/><path class="d" d="M3.2 10.4L5 12.4L6.8 10.4"/></svg>';
    const SORT_DOT = '<svg viewBox="0 0 10 14"><circle cx="5" cy="7" r="1.2"/></svg>';
    const qtyNum = w => { const m = qtyText(w).match(/^([\d,]+)주/); return m ? Number(m[1].replace(/,/g, '')) : null; };
    const SORT_KEYS = {
        lots: [l => l.name, l => l.qty, l => l.able, l => lotAmt(l) || null, l => l.sellPrice || null, l => l.price || null, l => l.pl, l => l.loanDt || null, l => l.maturity || null],
        watch: [w => w.status === '감시중' ? 1 : 0, w => w.status, w => w.name, w => watchAmt(w)?.v ?? null, qtyNum, w => condParts(w).length ? condLabel(w) : null, w => methodText(w), w => lastText(w) || null,
            w => w.loanDt || null, w => w.until || null, null]
    };
    const sorts = { lots: null, watch: null };
    function sortRows(name, list) {
        const sort = sorts[name]; if (!sort) return list;
        const key = SORT_KEYS[name][sort.index];
        const rows = list.map((x, i) => ({ x, i, v: key(x) }));
        rows.sort((a, b) => {
            const x = a.v, y = b.v;
            if (x == null || y == null) return x == null && y == null ? a.i - b.i : x == null ? 1 : -1;
            const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ko');
            return c * sort.direction || a.i - b.i;
        });
        return rows.map(r => r.x);
    }
    window.__ssSort = name => sorts[name]; // 화면 시험용
    function sortable(table, name) {
        const ths = [...table.tHead.rows[0].cells], items = [];
        ths.forEach((th, index) => {
            if (!SORT_KEYS[name][index]) return;
            const button = el('button', { type: 'button', class: 'sort-btn' }); button.append(...th.childNodes);
            const icon = el('em', { class: 'sort-icon', 'aria-hidden': 'true' }); button.append(icon); th.append(button); th.setAttribute('aria-sort', 'none');
            button.addEventListener('click', () => {
                const s = sorts[name];
                sorts[name] = !s || s.index !== index ? { index, direction: -1 } : s.direction === -1 ? { index, direction: 1 } : null;
                paint(); renderAll();
            });
            items.push({ th, icon, index });
        });
        function paint() {
            const s = sorts[name];
            for (const { th, icon, index } of items) { const on = s?.index === index; icon.innerHTML = on || !s ? SORT_ARROWS : SORT_DOT; th.setAttribute('aria-sort', on ? (s.direction < 0 ? 'descending' : 'ascending') : 'none'); }
        }
        paint();
    }
    // 값이 없어 '-'만 보이는 칸은 가운데 정렬(2026-12-14). 값이 있는 칸은 열의 정렬 그대로다
    const markDashes = table => { for (const td of table.tBodies[0].querySelectorAll('td')) td.classList.toggle('dash', td.textContent.trim() === '-'); };
    function renderLots() {
        const body = $('lotsTable').tBodies[0]; body.textContent = '';
        const lots = sortRows('lots', shown(state.lots));
        if (!lots.length) { body.append(el('tr', {}, el('td', { colspan: 9, class: 'empty' }, filter === 'spot' ? '현물 잔고가 없습니다' : filter === 'short' ? '대주 잔고가 없습니다' : '보유 종목이 없습니다'))); return; }
        for (const l of lots) {
            const tr = el('tr', { class: 'pick' + rowClass(l) + (l.key === selectedLot ? ' sel' : ''), tabindex: 0, onclick: () => pickLot(l.key), onkeydown: e => { if (e.key === 'Enter') pickLot(l.key); } },
                el('td', { title: `${dispName(l)} ${l.code}` }, el('span', { class: 'namecell strong' }, badges(l.nxt), el('span', { class: 'nm' }, el('span', { class: 'name' }, dispName(l), kindTag(l)), el('span', { class: 'code' }, l.code, acctTag(l))))),
                el('td', { class: 'r' }, fmt(l.qty)), el('td', { class: 'r' + (l.able < l.qty ? ' warn' : '') }, fmt(l.able) + (l.able < l.qty ? ` (미체결 ${fmt(l.qty - l.able)})` : '')),
                el('td', { class: 'r' }, fmt(lotAmt(l))), el('td', { class: 'r' }, fmt(l.sellPrice)), el('td', { class: 'r' }, fmt(l.price)),
                el('td', { class: 'r ' + (l.pl > 0 ? 'pl-up' : l.pl < 0 ? 'pl-down' : '') }, `${l.pl > 0 ? '+' : ''}${fmt(l.pl)} (${l.rate > 0 ? '+' : ''}${l.rate.toFixed(2)}%)`),
                el('td', { title: l.loanDt }, short(l.loanDt)), el('td', { title: l.maturity || '' }, short(l.maturity)));
            body.append(tr);
        }
    }
    function statusClass(s) { return s === '진입 대기' ? 'wait' : s === '감시중' ? 'on' : s === '중지' || s === '만료' ? 'off' : ACTIVE.includes(s) ? 'busy' : s === '체결완료' ? 'done' : 'bad'; }
    // 청산 조건 꼬리표(2026-11-28): 익절 목표가(빨강 ≤) · 트레일링(보라) · 손절(파랑 ≥) 중 켠 것만. 좁은 열이라 가격만 보이고 자세한 내용은 풍선
    // 진입의 이평 기준(2026-12-13): 값 칸 없이 이평값과 직접 비교한다
    const EN_MA = { ma5: '실시간 5이평', ma10: '실시간 10이평', ma20: '실시간 20이평', m15x88: '15분봉 2이평' };
    const EN_BASE = { open: 'KRX 시가', nxtopen: 'NXT 시가', price: '현재가' };
    const enCmpText = w => EN_MA[w.cmp] ? EN_MA[w.cmp] : w.cmp === 'price' ? fmt(w.refPrice) + '원' : (w.pct >= 0 ? '+' : '') + Number(w.pct).toFixed(1) + '%';
    function entryShort(w) { return `${(EN_MA[w.cmp] ? '' : '진입 ') + (w.base === 'open' ? '시가' : w.base === 'nxtopen' ? 'NXT시가' : '현재가')} ${EN_OPS[w.op][0]} ${EN_MA[w.cmp] ? EN_MA[w.cmp].replace('실시간 ', '실').replace('15분봉 ', '15분 ') : enCmpText(w)}`; }
    function condParts(w) {
        if (w.entry) {
            const plan = w.plan ? condPartsCore({ ...w.plan, side: 'spot' }).map(([c, t, title]) => [c + ' dash', t, '예정 ' + title]) : [];
            return [['en', entryShort(w), `진입 조건: ${EN_BASE[w.base]} ${EN_OPS[w.op][0]} ${w.cmp === 'prev' ? '전일종가 ' : ''}${enCmpText(w)} · ~${w.until}`], ...plan];
        }
        return condPartsCore(w);
    }
    function condPartsCore(w) {
        const basis = b => b === 'reg' ? '등록 시 현재가' : '매입단가';
        const [to, ts, ro, so, ss] = isSpot(w) ? ['≥', '+', '≤', '≤', '-'] : ['≤', '-', '≥', '≥', '+'];
        return [targetActive(w) && ['tp', `${to} ${fmt(w.target)}`, `익절 목표가 ${to} ${fmt(w.target)}${w.targetMode === 'pct' ? ` (${basis(w.targetBasis)} ${ts}${w.targetPct}%)` : ''}`],
            trailActive(w) && ['tr', `${w.trailMin}분 ${w.trailMa}이평`, `익절 트레일링 ${w.trailMin}분봉 종가 ${ro} ${w.trailMa}이평`],
            stopActive(w) && ['sl', `${so} ${fmt(w.trigger)}`, `손절 ${so} ${fmt(w.trigger)}${w.stopMode === 'pct' ? ` (${basis(w.stopBasis)} ${ss}${w.stopPct}%)` : ''}`]].filter(Boolean);
    }
    const condLabel = w => condParts(w).map(p => p[2]).join(' · ') || '-';
    const condTags = w => el('span', { class: 'cond-tags' }, condParts(w).map(([c, t, title]) => el('span', { class: 'tag ' + c, title }, t)));
    function methodText(w) { if (w.entry) return `${w.upperLimit ? '상한가 지정가' : '+' + w.ticks + '틱 지정가'} · 정정 안 함`; return w.upperLimit ? (isSpot(w) ? '하한가 지정가' : '상한가 지정가') : `${isSpot(w) ? '-' : '+'}${w.ticks}틱` + (w.fix ? ` · 정정(한도 ${w.chasePct}%)` : ' · 정정 안 함') + (w.cancelPending ? ' · 미체결 취소' : '') + (w.allLots ? ' · 전체 대출일' : ''); }
    // 손익률(2026-12-05 사용자 요청): 매입단가 대비 +/-부호 소수점 1자리. 현물은 오르면 이익, 대주는 내리면 이익.
    // 감시 중에는 지금 현재가, 체결 뒤에는 체결가(여러 개면 평균)로 셈한다. 매입단가나 가격을 모르면 비워 둔다
    function pnlText(w, lots = state.lots) {
        if (w.entry) return '';
        const lot = lots.find(l => l.key === w.lotKey), avg = w.avgPrice || lot?.sellPrice || 0;
        const fills = [...new Set((w.orders || []).flatMap(o => o.fillPrices || []))];
        const px = ['체결완료', '부분체결'].includes(w.status) ? (fills.length ? fills.reduce((a, b) => a + b, 0) / fills.length : 0) : w.status === '감시중' ? lot?.price || 0 : 0;
        if (!avg || !px) return '';
        const r = (isSpot(w) ? px / avg - 1 : 1 - px / avg) * 100, t = (Math.round(r * 10) / 10).toFixed(1);
        return `손익 ${r > 0 && t !== '0.0' ? '+' : ''}${t}%`;
    }
    window.__ssPnlText = (w, lots) => pnlText(w, lots); // 화면 시험용
    window.__ssKrw = krwUnit; // 화면 시험용
    function lastText(w) { const t = lastTextBase(w), p = pnlText(w); return p ? (t ? t + ' · ' + p : p) : t; }
    function entryLast(w) {
        const hms = t => new Date(t + 9 * 3600000).toISOString().slice(11, 19);
        if (w.status === '진입 대기') {
            const st = states.spot;
            if (st && st.entryEnabled === false) return '진입 주문 off · 판정 안 함';
            if (!(st?.accounts?.find(a => a.id === w.acct)?.enabled ?? st?.enabled)) return '자동 주문 off · 판정 안 함';
            return w.lastCheck ? hms(w.lastCheck.at) + ' ' + w.lastCheck.text : (w.base === 'price' ? '판정 대기' : '시가 대기');
        }
        if (ACTIVE.includes(w.status)) { const o = (w.orders || [])[0]; return o && o.price ? `${o.ex} 매수 ${fmt(o.price)} · ${o.filled || 0}/${o.qty}주 체결` : `${fmt(w.firePrice)} 발동 · 주문 내는 중`; }
        if (w.status === '만료') return w.note ? `만료 · ${w.note}` : `진입 유효기간 종료(${w.until} 20:00)`;
        if (w.status === '중지') return state.halted ? '전체 감시 중지됨' : '감시 꺼짐';
        return w.note || w.status;
    }
    function lastTextBase(w) {
        if (w.entry) return entryLast(w);
        if (w.status === '감시중') {
            const st = states[w.side] || state;
            if (!(st.accounts?.find(a => a.id === w.acct)?.enabled ?? st.enabled)) return '자동 주문 off · 판정 안 함'; // 그 감시 건 계좌 기준(2026-11-26), 현물 · 대주 스위치는 따로(2026-12-05)
            const parts = [];
            if (w.lastCheck && (stopActive(w) || targetActive(w))) parts.push(new Date(w.lastCheck.at + 9 * 3600000).toISOString().slice(11, 19) + ' ' + w.lastCheck.text);
            if (trailActive(w)) parts.push(w.trail ? w.trail.text : `트레일링 ${w.trailMin}분봉이 끝나면 판정`);
            return parts.join(' · ') || '판정 대기';
        }
        // 주문 처리 중(발동 · 주문접수 · 정정중 · 미체결): 지금 주문 가격 · 정정 횟수 · 체결 수량
        if (ACTIVE.includes(w.status)) {
            const os = w.orders || [];
            if (!os.length || !os.some(o => o.price)) return `${fmt(w.firePrice)} 발동 · 주문 내는 중`;
            return os.filter(o => o.price).map(o => `${o.ex} 주문 ${fmt(o.price)}${o.cap && o.price >= o.cap ? '(한도)' : ''} · 정정 ${o.attempts || 0}회 · ${o.filled || 0}/${o.qty}주 체결`).join(' / ');
        }
        if (w.status === '만료') return `유효기간 종료(${w.until} 20:00)`;
        if (w.status === '중지') return state.halted ? '전체 감시 중지됨' : '감시 꺼짐';
        return w.note || (w.log?.length ? '' : '') || w.status;
    }
    window.__ssLastText = w => lastText(w); // 화면 시험용(판정 · 결과 문구 확인)
    window.__ssQtyTextWith = (w, lots) => qtyText(w, lots); // 화면 시험용(수량 칸)
    // 할당(2026-11-24): 같은 대출일 묶음에 감시 건을 여러 개 둘 수 있다. 주문 전(감시중 · 중지) 건의 수량은 그 묶음에 할당된 것으로 보고,
    // 새 건의 가능수량은 남은 수량이다(서버 short-stoploss-service.js와 같은 규칙). 등록 때 정한 주 수는 w.shares, 그때 보유수량은 w.baseQty
    const ALLOC = ['감시중', '중지'];
    // 수량 %: −1은 "100%-1주"(가능수량에서 1주를 남김), 그 밖에는 내림 · 최소 1주(서버 pctShares와 같음)
    function pctShares(base, v) { return v === -1 ? Math.max(0, base - 1) : base >= 1 ? Math.max(1, Math.floor(base * v / 100)) : 0; }
    function pctLabel(v) { return v === -1 ? '100%-1주' : v + '%'; }
    // 등록(수정) 뒤 체결로 보유가 늘면 % 건은 늘어난 만큼도 같은 %로 더한다(서버 grownShares와 같음, 2026-12-04)
    function grownShares(w, lot) {
        if (w.qtyMode !== 'pct' || !(w.baseQty > 0) || !lot || lot.key !== w.lotKey) return 0;
        const d = lot.qty - w.baseQty;
        return d > 0 ? (w.qtyValue === -1 ? d : Math.floor(d * w.qtyValue / 100)) : 0;
    }
    function watchShares(w, lot) {
        if (w.shares > 0) return w.shares + grownShares(w, lot);
        if (!lot) return w.qtyMode === 'shares' ? w.qtyValue : null;
        return w.qtyMode === 'pct' ? pctShares(lot.able, w.qtyValue) : Math.min(w.qtyValue, lot.able);
    }
    function remainingFor(lot, exceptId) {
        if (!lot || typeof lot.qty !== 'number') return null; // 잔고에서 사라진 건(보유 모름)
        const used = (state?.watches || []).filter(w => w.lotKey === lot.key && w.id !== exceptId && ALLOC.includes(w.status)).reduce((a, w) => a + (watchShares(w, lot) || 0), 0);
        return Math.max(0, lot.able - used);
    }
    // 감시 · 청산수량(2026-11-24): 청산 전에는 감시수량, 청산 뒤에는 청산(체결)수량. 둘 다 "N주 (보유수량 대비 %)"
    // 예: 보유 10주를 6주 · 4주 두 건으로 나누면 6주 (60%), 4주 (40%)
    function watchQty(w, lots = state.lots) {
        const lot = lots.find(l => l.key === w.lotKey), os = (w.orders || []).filter(o => o.qty > 0);
        let n, base = w.baseQty || 0;
        if (os.length) {
            const filled = os.reduce((a, o) => a + (o.filled || 0), 0);
            n = w.status === '체결완료' ? filled : os.reduce((a, o) => a + o.qty, 0);
            if (!base) base = os.every(o => o.able > 0) ? os.reduce((a, o) => a + o.able, 0) : (lot?.qty || 0) + filled; // 예전 건: 주문 때 가능수량 또는 남은 보유 + 체결
        } else {
            n = watchShares(w, lot);
            if (!base || grownShares(w, lot) > 0) base = lot?.qty || base; // 등록 뒤 체결로 보유가 늘었으면 지금 보유 대비
        }
        return { n, base, lot, os };
    }
    function qtyText(w, lots = state.lots) {
        if (w.entry) { if (w.qtyMode === 'shares') return `예정 ${fmt(w.qtyValue)}주`; const p = (w.plan?.estEntry || 0) ? addTicksC(w.plan.estEntry, w.ticks || 10, w.etf) : 0; return p ? `예정 약 ${fmt(Math.floor(w.qtyValue / p))}주` : '예정'; }
        const { n, base } = watchQty(w, lots);
        if (n == null) return w.qtyMode === 'pct' ? `- (${pctLabel(w.qtyValue)})` : '-';
        return `${fmt(n)}주${base > 0 ? ` (${Math.min(100, Math.round(n / base * 100))}%)` : ''}`;
    }
    // 금액 열(2026-12-02 사용자 요청): 잔고 매입액(공매도액) = 키움 매입금액(없으면 보유수량 × 단가),
    // 감시 · 청산액 = 감시 · 청산수량 칸의 주 수 × 단가. 청산(체결완료) 전에는 매입단가(등록 때 값, 없으면 지금 잔고 단가),
    // 체결완료 뒤에는 체결가. 체결가가 여러 개면 체결가별 수량을 몰라 평균으로 셈하고 '약'을 붙인다(approx)
    const lotAmt = l => l.purAmt || (l.sellPrice && l.qty ? l.sellPrice * l.qty : 0);
    function watchAmt(w, lots = state.lots) {
        if (w.entry) return w.qtyMode === 'amount' ? { v: w.qtyValue, planned: true } : null;
        const { n, lot, os } = watchQty(w, lots);
        if (!n) return n === 0 ? { v: 0 } : null;
        if (w.status === '체결완료' && os.length) {
            const prices = [...new Set(os.flatMap(o => o.fillPrices || []))];
            if (!prices.length) return null;
            return { v: Math.round(n * prices.reduce((a, b) => a + b, 0) / prices.length), approx: prices.length > 1 };
        }
        const avg = w.avgPrice || lot?.sellPrice || 0;
        return avg ? { v: n * avg } : null;
    }
    const amtText = w => { const a = watchAmt(w); return a ? (a.planned ? '예정 ' : a.approx ? '약 ' : '') + fmt(a.v) : '-'; };
    window.__ssAmtWith = (w, lots) => watchAmt(w, lots); // 화면 시험용(감시 · 청산액 칸)
    function renderWatches() {
        const body = $('watchTable').tBodies[0]; body.textContent = '';
        const ws = shown(state.watches);
        $('watchSummary').textContent = `감시중 ${ws.filter(w => w.status === '감시중').length}건 · 처리 중 ${ws.filter(w => ACTIVE.includes(w.status)).length}건 · 체결 ${ws.filter(w => w.status === '체결완료').length}건`;
        const toggles = ws.filter(isToggle);
        // 전체 삭제(2026-12-16 사용자 요청): 지금 목록에 보이는 건 중 처리 중이 아닌 건을 모두 지운다. 체크는 누를 때만 쓰고 바로 해제
        $('watchDelAll').disabled = !ws.some(w => !ACTIVE.includes(w.status)); $('watchDelAll').checked = false;
        const all = $('watchAll'); all.disabled = !toggles.length || toggles.every(w => states[w.side]?.halted);
        const on = toggles.filter(isOn).length;
        all.checked = toggles.length > 0 && on === toggles.length; all.indeterminate = on > 0 && on < toggles.length;
        if (!ws.length) { body.append(el('tr', {}, el('td', { colspan: 11, class: 'empty' }, '감시 조건이 없습니다. 잔고에서 행을 고르고 조건을 추가하세요.'))); return; }
        for (const w of sortRows('watch', ws)) {
            const canToggle = isToggle(w) && !states[w.side]?.halted;
            const box = el('input', { type: 'checkbox', 'aria-label': `${w.name} 감시`, disabled: !canToggle });
            box.checked = isOn(w);
            box.addEventListener('click', e => e.stopPropagation());
            box.addEventListener('change', () => act(() => api('POST', `/watches/${w.id}/enabled`, { enabled: box.checked }, w.side)));
            const buttons = el('span', { class: 'row' });
            if (!ACTIVE.includes(w.status)) buttons.append(el('button', { type: 'button', class: 'btn small', onclick: e => { e.stopPropagation(); if (confirm(`${w.name}(${w.loanDt || '현금'}) 감시 조건을 지울까요?`)) act(() => api('DELETE', `/watches/${w.id}`, undefined, w.side)); } }, '삭제'));
            if (w.status === '만료' && !w.entry) buttons.append(el('button', { type: 'button', class: 'btn small', onclick: e => { e.stopPropagation(); pickWatch(w.id); setFold(true); $('until').focus(); openCal(); } }, '연장'));
            buttons.append(el('button', { type: 'button', class: 'btn small link', onclick: e => { e.stopPropagation(); showLog(w.id); } }, '기록'));
            body.append(el('tr', { class: 'pick' + rowClass(w) + (w.id === selectedWatch ? ' sel' : ''), onclick: () => pickWatch(w.id) },
                el('td', {}, box), el('td', {}, el('span', { class: 'st ' + statusClass(w.status) }, w.status)),
                el('td', { title: `${dispName(w)} ${w.code}` }, el('span', { class: 'namecell' }, badges(w.nxt), el('span', { class: 'nm' }, el('span', { class: 'name' }, dispName(w), kindTag(w), w.entry || w.fromEntry ? el('span', { class: 'kind en', title: '진입 조건으로 등록한 건' }, '진입') : ''), el('span', { class: 'code' }, w.code, acctTag(w))))),
                el('td', { class: 'r' }, amtText(w)), el('td', { class: 'r' }, qtyText(w)), el('td', { class: 'wrap', title: condLabel(w) }, condTags(w)), el('td', { class: 'wrap', title: methodText(w) }, methodText(w)),
                el('td', { class: 'wrap ' + (['실패', '확인 필요', '부분체결'].includes(w.status) ? 'loss' : 'muted') }, lastText(w)),
                el('td', { title: w.loanDt }, short(w.loanDt)), el('td', { title: '~' + w.until }, '~' + short(w.until)), el('td', {}, buttons)));
        }
    }

    // ---- 설정란 ----
    function currentLot() { if (entryActive() && enTarget) return entryLot(); const w = state?.watches.find(x => x.id === selectedWatch); return state?.lots.find(l => l.key === (w ? w.lotKey : selectedLot)) || (w ? { key: w.lotKey, rawKey: w.rawLotKey, side: w.side, code: w.code, name: w.name, kind: w.kind, loanDt: w.loanDt, maturity: w.maturity, nxt: w.nxt, acct: w.acct, account: w.account, able: 0 } : null); }
    function fillLotInfo(lot) {
        if (lot !== null && entryActive()) return; // 진입 모드: 종목 줄은 입력 칸(fillEntryInfo)이 맡는다. 폴링마다 읽기 전용 글자로 되돌리면 입력 중에 칸이 계속 바뀐다(2026-12-06 사용자 지적)
        const name = $('fName'); if ($('enAcWrap')?.parentNode === name) $('enHolder').append($('enAcWrap')); // 진입 종목 입력 칸은 지우기 전에 보관함으로
        name.textContent = '';
        if (!lot) { name.textContent = '-'; $('fLot').textContent = '-'; $('fAcct').textContent = '-'; return; }
        // 종목 줄(2026-12-02 사용자 요청: 종목명이 길면 현금 꼬리표가 다음 줄로 넘어가 설정란 높이가 바뀌었다):
        // KRX · NXT → 현금 · 융자(대주) 꼬리표 위 · 종목코드 아래 → 종목명 순서로 한 줄에 두고, 긴 종목명은 말줄임(전체 이름은 마우스를 올리면)
        name.append(badges(lot.nxt), el('span', { class: 'fn-kc' }, kindTag(lot), el('span', { class: 'code' }, lot.code)), el('span', { class: 'fn-name', title: lot.name }, lot.name));
        // 가능수량은 다른 감시 건(감시중 · 중지)에 할당한 수량을 뺀 남은 수량(2026-11-26 사용자 지적: 등록한 수량까지 다 가능으로 보였음)
        const rem = remainingFor(lot, selectedWatch), held = rem == null ? lot.able : rem;
        // 대출일 · 만기일은 잔고 표에 있어 설정란에서는 가능수량만 보인다(2026-11-26 사용자 요청: 제목 '대출일' → '가능수량').
        // 매입단가(2026-11-28): 잔고의 공매도단가. 손절 · 익절 %의 기준
        const avg = avgOf(lot);
        $('fLot').textContent = `${fmt(held)}주${rem != null && rem < lot.able ? ` (감시 등록 ${fmt(lot.able - rem)}주 제외)` : ''}${avg ? ` · 매입단가 ${fmt(avg)}` : ''}`;
        $('fAcct').textContent = acct8(lot.account || state?.account) || '-'; // 계좌는 대출일 아래 따로, 앞 8자리(2026-11-24)
    }
    // 매입단가 · 등록 시 현재가: 고친 건은 등록 때 값, 새 건은 지금 잔고 값
    const selWatch = () => state?.watches.find(x => x.id === selectedWatch);
    const selSide = () => selWatch()?.side || side;
    const avgOf = lot => lot?.sellPrice || selWatch()?.avgPrice || 0;
    const regOf = lot => selWatch()?.regPrice || lot?.price || 0;
    function defaultUntil(lot) { const d = new Date(kstDay(serverNow()) + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return adjust(d.toISOString().slice(0, 10), lot).value; }
    // 유효기간 칸은 비워 두지 않고 처음부터 기본값(오늘 + 1개월)을 넣는다(2026-11-21). 사용자가 직접 고르기 전까지(untilAuto)는
    // 서버 시각 · 휴장일 달력 · 고른 잔고의 만기일을 받은 뒤와 날짜가 바뀐 뒤에도 기본값을 다시 맞춘다. 칸을 지우면 기본값으로 돌아간다.
    let untilAuto = true;
    function autoUntil() {
        if (!untilAuto || selectedWatch || document.activeElement === $('until')) return;
        const v = defaultUntil(currentLot()); if ($('until').value !== v) $('until').value = v;
    }
    let triggerAuto = false;
    function autoTrigger() {
        if (!triggerAuto || selectedWatch) return;
        const lot = currentLot(); if (!lot?.price) return;
        const v = fmt(lot.price); $('trigger').placeholder = '현재 ' + fmt(lot.price);
        if ($('trigger').value !== v) { $('trigger').value = v; updateForm(); }
    }
    function pickLot(key) {
        const row = state.lots.find(l => l.key === key); if (row) setSide(row.side); // 설정란 방향은 고른 행을 따른다(2026-12-05)
        if (entryActive()) { enTarget = null; if (row && (row.kind === 'cash' || row.kind === 'loan')) { const r = document.querySelector(`input[name="enCredit"][value="${row.kind === 'loan' ? 'credit' : 'cash'}"]`); if (r) r.checked = true; if (row.acct && accounts().length > 1) { $('enAcct').value = row.acct; $('enAcct').dataset.touched = '1'; } loadEntryTarget(row.code); } else $('enOn').checked = false; } // 진입 종목은 고른 잔고 행의 종목(현금 행은 현금, 융자 행은 신용 · 같은 계좌, 대주 행은 진입 대상이 아님)
        selectedLot = key; selectedWatch = '';
        const lot = currentLot();
        fillLotInfo(lot);
        // 수량은 남은 가능수량 기준으로 다시 채운다(2026-11-27 사용자 지적): 감시 건을 보다가 같은 종목 잔고를 고르면 '주' 칸에 그 감시 건 수량(예: 171주)이 남아
        // 남은 1주보다 많다며 조건 추가가 꺼졌다. '주' 칸 = 남은 수량, % = 기본 100%-1주(남은 수량이 1주뿐이면 1주를 남길 수 없어 100%)
        const rem = remainingFor(lot, ''); $('qtyPct').value = rem != null && rem < 2 ? 100 : -1; $('qtyShares').value = rem != null && rem >= 1 ? String(rem) : '';
        // 감시가 기본값(2026-11-23): 현재가를 넣어 두어 고치지 않고도 바로 조건 추가를 할 수 있다(청산이라 업틱룰과 무관, 사용자 결정).
        // 현재가 = 감시가라 등록하면 바로 발동할 수 있어, 조건 추가 때 확인을 받는다.
        // 칸을 직접 고치거나 화살표를 쓰기 전까지(triggerAuto)는 현재가가 바뀌면 따라간다. 칸을 비우면 회색 "현재 ○○"만 보인다
        $('trigger').value = ''; $('trigger').placeholder = lot?.price ? '현재 ' + fmt(lot.price) : ''; triggerAuto = true; autoTrigger();
        // 청산 조건 기본값(2026-11-28): 손절 · 원(현재가)만 켜짐 = 예전과 같음. 익절은 꺼 두고, 켜면 목표가 매입단가 ∓3%(2026-11-29: 대주 −3% · 현물 +3%, 예전 −5%) · 트레일링 15분 10이평
        setExit({ stopOn: true, stopMode: 'price', stopPct: 3, stopBasis: 'avg', profitOn: false, targetOn: true, targetMode: 'pct', targetPct: 3, targetBasis: 'avg', target: 0, trailOn: false, trailMin: 15, trailMa: 10 }); fillTarget(lot);
        $('until').value = defaultUntil(lot); untilAuto = true; $('calNote').hidden = true;
        $('formMode').textContent = '새 조건';
        renderAll(); updateForm();
        $('trigger').focus();
    }
    // 청산 조건 설정 접기 · 펴기(2026-11-20). 접어도 잔고 · 감시 목록의 가로폭은 그대로 두고(접기 직전 폭으로 고정),
    // 독립창 앱에서는 창 오른쪽 끝을 화살표 옆까지 줄이고 펴면 그만큼 다시 늘린다(앱이 창 왼쪽 위 위치를 그대로 둔다).
    // 앱이 아닌 브라우저 탭에서는 창 크기는 그대로이고 오른쪽이 비어 보인다.
    // 접힘 상태는 저장해 두고 다음에 열 때 그대로 연다. 창 위치 · 크기는 앱이 기억한다(접은 채 닫았으면 접은 크기).
    const native = window.chrome?.webview;
    const resizeWindow = dw => { if (native && dw) native.postMessage(`resize-window:${Math.round(dw)},0,${window.innerWidth},${window.innerHeight}`); };
    // 펼 때 돌아갈 창 안쪽 폭(CSS px). 늘릴 양을 그때 다시 계산해(목표 폭 - 지금 폭) 반올림 오차가 접고 펼 때마다 쌓이지 않게 한다
    let foldOpenWidth = 0, foldPending = false;
    const saveFold = left => { try { localStorage.setItem('short-stoploss-fold', JSON.stringify(left ? { closed: true, left, openWidth: foldOpenWidth } : { closed: false })); } catch {} };
    function setFold(open, { restore } = {}) {
        const left = document.querySelector('.ss-left');
        if (open === !document.body.classList.contains('form-closed') || foldPending) return;
        if (!open) {
            const width = restore ? restore.left : left.getBoundingClientRect().width;
            left.style.flex = `0 1 ${width}px`;
            document.body.classList.add('form-closed');
            if (restore) foldOpenWidth = restore.openWidth;
            else {
                const need = Math.ceil($('foldBtn').closest('.ss-fold').getBoundingClientRect().right) + 12;
                foldOpenWidth = native ? window.innerWidth : 0;
                if (native && window.innerWidth > need) resizeWindow(need - window.innerWidth);
            }
            saveFold(width);
        } else {
            // 펴기(2026-11-28 사용자 지적): 창이 아직 좁을 때 설정란을 먼저 보이면 자리가 없어 왼쪽 아래로 줄바꿈돼 보였다가
            // 창이 늘어난 뒤 오른쪽으로 옮겨 간다. 독립창 앱에서는 창을 먼저 늘리고, 폭이 다 늘어난 뒤(또는 0.8초 뒤) 설정란을 보인다
            const target = foldOpenWidth, grow = native && target > window.innerWidth ? target - window.innerWidth : 0;
            const show = () => { foldPending = false; left.style.flex = ''; document.body.classList.remove('form-closed'); };
            if (grow) {
                foldPending = true;
                const done = () => { if (!foldPending) return; removeEventListener('resize', check); clearTimeout(timer); show(); };
                const check = () => { if (window.innerWidth >= target - 2) done(); };
                addEventListener('resize', check); const timer = setTimeout(done, 800);
                resizeWindow(grow);
            } else show();
            foldOpenWidth = 0;
            saveFold(0);
        }
        const b = $('foldBtn'), label = open ? '청산 조건 설정 접기' : '청산 조건 설정 펴기';
        b.setAttribute('aria-expanded', String(open)); b.setAttribute('aria-label', label); b.title = label;
    }
    try { const f = JSON.parse(localStorage.getItem('short-stoploss-fold') || 'null'); if (f && f.closed && f.left > 0) setFold(false, { restore: { left: f.left, openWidth: Math.max(0, Number(f.openWidth) || 0) } }); } catch {}
    $('foldBtn').addEventListener('click', () => setFold(document.body.classList.contains('form-closed')));
    function pickWatch(id) {
        const w = state.watches.find(x => x.id === id); if (!w) return;
        setSide(w.side);
        selectedWatch = id; selectedLot = w.lotKey; triggerAuto = false;
        // 진입 건은 진입 칸과 예정 청산 조건(exitInput)을 채운다. 청산 건을 고르면 진입 칸은 끈다
        const src = w.entry ? { stopOn: false, profitOn: false, ticks: 10, upperLimit: false, fix: true, chasePct: 10, qtyMode: 'pct', qtyValue: -1, allLots: false, cancelPending: true, until: '', ...(w.exitInput || {}) } : w;
        if (w.entry) {
            $('enOn').checked = true; { const r = document.querySelector(`input[name="enCredit"][value="${w.credit ? 'credit' : 'cash'}"]`); if (r) r.checked = true; if (accounts().length > 1) { $('enAcct').value = w.acct || ''; $('enAcct').dataset.touched = '1'; } } $('enBox').classList.remove('fold'); $('enFold').textContent = '▴'; $('enFold').setAttribute('aria-expanded', 'true');
            $('enBase').value = w.base; $('enOp').value = w.op; $('enCmp').value = w.cmp; if (w.cmp === 'prev') enPct = (w.pct >= 0 ? '+' : '') + Number(w.pct).toFixed(1); enPrice = w.refPrice || 0; enPriceCode = w.code; setEnMode(w.cmp);
            document.querySelector(`input[name="enQtyMode"][value="${w.qtyMode}"]`).checked = true; if (w.qtyMode === 'amount') $('enAmt').value = fmt(w.qtyValue); else $('enShares').value = String(w.qtyValue);
            $('enTicks').value = String(w.ticks); $('enUpper').checked = !!w.upperLimit; $('enUntil').value = w.until; $('enSearch').value = `${w.name} ${w.code}`;
            enTarget = { code: w.code, name: w.name, etf: w.etf, nxt: w.nxt, prev: w.prevClose || 0, price: 0, upper: 0, lower: 0, open: 0 }; loadEntryTarget(w.code, true);
        } else { $('enOn').checked = false; enTarget = null; }
        fillLotInfo(w.entry ? null : currentLot());
        $('trigger').value = src.trigger ? fmt(src.trigger) : ''; setExit(src); fillTarget(currentLot()); $('ticks').value = src.ticks; $('upperLimit').checked = !!src.upperLimit; $('fix').checked = src.fix !== false; $('chasePct').value = src.chasePct || 10;
        document.querySelector(`input[name="qtyMode"][value="${src.qtyMode}"]`).checked = true;
        if (src.qtyMode === 'pct') $('qtyPct').value = src.qtyValue; else $('qtyShares').value = src.qtyValue;
        $('allLots').checked = !!src.allLots; $('cancelPending').checked = src.cancelPending !== false; $('until').value = src.until || defaultUntil(currentLot()); $('calNote').hidden = true;
        $('formMode').textContent = w.entry ? `진입 건 수정 (${w.status})` : `감시 건 수정 (${w.status})`;
        renderAll(); updateForm();
    }
    // 청산 조건 칸 채우기(새 건 기본값 · 고르는 감시 건). 예전 건(stopOn 없음)은 손절 · 원
    function setExit(w) {
        const radio = (name, v) => { const r = document.querySelector(`input[name="${name}"][value="${v}"]`); if (r) r.checked = true; };
        $('stopOn').checked = w.stopOn !== false; radio('stopMode', w.stopMode === 'pct' ? 'pct' : 'price');
        $('stopPct').value = (SPOT() ? '-' : '+') + (Number(w.stopPct) || 3).toFixed(1); $('stopBasis').value = w.stopBasis === 'reg' ? 'reg' : 'avg';
        $('profitOn').checked = !!w.profitOn; $('targetOn').checked = w.targetOn !== false; radio('targetMode', w.targetMode === 'price' ? 'price' : 'pct');
        $('targetPct').value = (SPOT() ? '+' : '-') + (Number(w.targetPct) || 3).toFixed(1); $('targetBasis').value = w.targetBasis === 'reg' ? 'reg' : 'avg';
        $('targetPrice').value = w.target ? fmt(w.target) : '';
        $('trailOn').checked = !!w.trailOn; $('trailMin').value = String(w.trailMin || 15); $('trailMa').value = String(w.trailMa || 10);
    }
    // 목표가(원) 칸 기본값(2026-11-28 사용자 요청: 비워 두지 않음): % 기본값과 같은 가격, 매입단가를 모르면 현재가.
    // 2026-11-29 사용자 결정: 대주 매입단가 −3%(호가 내림), 현물 매입단가 +3%(호가 올림)
    function fillTarget(lot) {
        if (num($('targetPrice').value)) return;
        const avg = avgOf(lot), p = avg ? (SPOT() ? ceilTick(avg * 1.03, lot.etf) : floorTick(avg * 0.97, lot.etf)) : lot?.price || 0;
        $('targetPrice').value = p ? fmt(p) : '';
    }
    function formValue() {
        const mode = document.querySelector('input[name="qtyMode"]:checked').value;
        const radio = name => document.querySelector(`input[name="${name}"]:checked`)?.value;
        return { stopOn: $('stopOn').checked, stopMode: radio('stopMode'), stopPct: pctNum($('stopPct').value), stopBasis: $('stopBasis').value,
            profitOn: $('profitOn').checked, targetOn: $('targetOn').checked, targetMode: radio('targetMode'), target: num($('targetPrice').value), targetPct: pctNum($('targetPct').value), targetBasis: $('targetBasis').value,
            trailOn: $('trailOn').checked, trailMin: +$('trailMin').value, trailMa: +$('trailMa').value,
            trigger: num($('trigger').value), ticks: +$('ticks').value, upperLimit: $('upperLimit').checked, fix: $('fix').checked, chasePct: +$('chasePct').value,
            qtyMode: mode, qtyValue: mode === 'pct' ? +$('qtyPct').value : num($('qtyShares').value),
            allLots: $('allLots').checked, cancelPending: $('cancelPending').checked, until: $('until').value };
    }
    function updateForm() {
        renderEntry();
        const v = formValue(), lot = currentLot();
        $('chasePct').disabled = !v.fix || v.upperLimit; $('fix').disabled = v.upperLimit; $('ticks').disabled = v.upperLimit; // 상한가(현물은 하한가)로면 틱은 안 씀
        $('qtyPct').disabled = v.qtyMode !== 'pct'; $('qtyShares').disabled = v.qtyMode !== 'shares';
        { const rem = remainingFor(lot, selectedWatch), n = num($('qtyShares').value), off = v.qtyMode !== 'shares' || !lot || rem != null && rem < 1;
          $('sharesUp').disabled = off || rem != null && n >= rem; $('sharesDown').disabled = off || n === 1; }
        // 청산 조건(2026-11-28): 켠 것만 판정. %는 기준가(매입단가 · 등록 시 현재가)로 원 단위 값을 미리 계산해 괄호에 보인다(서버도 같은 계산으로 저장)
        const ex = exitState(v, lot);
        // 감시가 · 목표가 범위(2026-11-23): 그날 하한가 ~ 상한가. 넘으면 조건 추가를 끄고 이유를 추격 한도 자리에 보인다
        const up = lot?.upper || 0, low = lot?.lower || 0;
        const outOf = (p, name) => !p ? '' : up && p > up ? `${name}가 상한가 ${fmt(up)}보다 높습니다` : low && p < low ? `${name}가 하한가 ${fmt(low)}보다 낮습니다` : '';
        const range = (ex.stop && outOf(ex.stopPrice, '감시가')) || (ex.target && outOf(ex.targetPrice, '목표가')) || '';
        // 추격 한도 미리보기: 손절 감시가, 손절을 껐으면 목표가, 둘 다 없으면 현재가로 계산
        const capBase = ex.stop ? ex.stopPrice : ex.target ? ex.targetPrice : ex.trail ? lot?.price || 0 : 0;
        // 대주: 기준가 + %를 내림, 상한가를 넘으면 상한가. 현물: 기준가 − %를 올림, 하한가보다 낮으면 하한가(서버 주문도 같음)
        const cap = !capBase ? 0 : SPOT() ? ceilTick(capBase * (1 - v.chasePct / 100), lot?.etf) : floorTick(capBase * (1 + v.chasePct / 100), lot?.etf);
        const limitName = SPOT() ? '하한가' : '상한가', atLimit = SPOT() ? low && cap <= low : up && cap >= up;
        $('chaseNote').textContent = range || (!v.fix || v.upperLimit ? (v.upperLimit ? `${limitName} 주문` : '정정 안 함') : !cap ? '-원' : atLimit ? `${fmt(SPOT() ? low : up)}원(${limitName})` : `${fmt(cap)}원`);
        $('chaseNote').classList.toggle('warn', !!range); $('chaseNote').classList.toggle('warnfloat', !!range);
        const w = state?.watches.find(x => x.id === selectedWatch);
        // 수량은 남은 가능수량까지(2026-11-24): 다른 감시 건에 할당한 수량을 뺀 나머지. %는 남은 수량 기준으로 주 수를 보여 준다
        const rem = remainingFor(lot, selectedWatch);
        const pctN = rem == null ? null : pctShares(rem, v.qtyValue);
        const qtyErr = rem == null ? '' : rem < 1 ? '남은 가능수량이 없습니다(다른 감시 건에 모두 할당)' : v.qtyMode === 'shares' && v.qtyValue > rem ? `남은 가능수량 ${fmt(rem)}주보다 많습니다` : v.qtyMode === 'pct' && v.qtyValue === -1 && rem < 2 ? '100%-1주는 남은 가능수량이 2주 이상일 때만 쓸 수 있습니다' : '';
        // 수량 줄(2026-11-27 사용자 결정): "남은 N주의" 문구는 없애고, % 드롭다운 뒤 주 수는 '주'를 골라도 그대로 보인다
        // (수량 % · 주를 바꿔도 줄 너비 · 창 크기가 변하지 않게). '주'를 고른 동안에도 드롭다운의 %로 계산한 주 수다.
        const pctCalc = rem == null || rem < 1 ? 0 : pctShares(rem, Number($('qtyPct').value));
        $('qtyCalc').textContent = pctCalc >= 1 ? `${fmt(pctCalc)}주` : '';
        $('qtyNote').textContent = qtyErr; $('qtyNote').hidden = !qtyErr;
        const entryMode = entryActive(), exOk = ex.valid || entryMode && !v.stopOn && !v.profitOn;
        const ok = !!lot && exOk && !range && !qtyErr && (v.qtyMode === 'pct' || v.qtyValue >= 1) && !busy && entryValid();
        // 진입 건을 고른 채 조건(기준 시점 · 비교 · 값 · 계좌)을 바꾸면 '조건 추가'로 새 건을 더 만들 수 있다(2026-12-14). 같은 조건은 두 번 누름을 막으려 꺼 둔다.
        $('addBtn').disabled = !ok || !!w && !(w.entry && entryMode && entryChanged(w)); $('editBtn').disabled = !ok || !w || ACTIVE.includes(w.status) || ['체결완료', '부분체결', '잔고없음'].includes(w.status) || (!!w.entry !== entryMode);
        // 파란 버튼(2026-11-27 사용자 결정): 새로 설정할 때는 조건 추가, 감시 목록의 건을 고르면 조건 수정. 고른 채 조건 추가도 켜지면 둘 다 파란색(2026-12-14)
        $('addBtn').classList.toggle('primary', !w || !$('addBtn').disabled); $('editBtn').classList.toggle('primary', !!w);
        $('fromDay').textContent = kstDay(serverNow()) + ' ~';
        // 화살표: 상한가에 닿으면 ↑, 하한가(없으면 1원)에 닿으면 ↓를 더 누를 수 없다
        const base = v.trigger || lot?.price || 0, floor = Math.max(1, low), stopPriceOn = v.stopOn && v.stopMode === 'price';
        $('trigUp').disabled = !stopPriceOn || !lot || !base || (up > 0 && base >= up);
        $('trigDown').disabled = !stopPriceOn || !lot || !base || (v.trigger ? v.trigger <= floor : floorTick(base, lot.etf) < floor);
        const tBase = v.target || lot?.price || 0, targetPriceOn = v.profitOn && v.targetOn && v.targetMode === 'price';
        $('tgUp').disabled = !targetPriceOn || !lot || !tBase || (up > 0 && tBase >= up);
        $('tgDown').disabled = !targetPriceOn || !lot || !tBase || (v.target ? v.target <= floor : floorTick(tBase, lot.etf) < floor);
        renderExit(v, lot, ex); placeWarns();
    }
    // 켠 조건 · 원 단위 값 · 등록 가능 여부
    function exitState(v, lot) {
        const basis = b => b === 'reg' ? regOf(lot) : avgOf(lot);
        // % → 원(서버와 같은 계산): 대주 손절 올림(+%) · 목표가 내림(−%), 현물 손절 내림(−%) · 목표가 올림(+%)
        const okPct = (b, p) => basis(b) && p >= 0.1 && p <= 50;
        const stopPrice = v.stopMode === 'pct' ? (okPct(v.stopBasis, v.stopPct) ? (SPOT() ? floorTick(basis(v.stopBasis) * (1 - v.stopPct / 100), lot?.etf) : ceilTick(basis(v.stopBasis) * (1 + v.stopPct / 100), lot?.etf)) : 0) : v.trigger;
        const targetPrice = v.targetMode === 'pct' ? (okPct(v.targetBasis, v.targetPct) ? (SPOT() ? ceilTick(basis(v.targetBasis) * (1 + v.targetPct / 100), lot?.etf) : floorTick(basis(v.targetBasis) * (1 - v.targetPct / 100), lot?.etf)) : 0) : v.target;
        const stop = v.stopOn && stopPrice > 0, target = v.profitOn && v.targetOn && targetPrice > 0, trail = v.profitOn && v.trailOn;
        // 켠 조건은 값이 있어야 하고, 하나 이상 켜져 있어야 한다
        const valid = (!v.stopOn || stop) && (!(v.profitOn && v.targetOn) || target) && (stop || target || trail);
        return { stopPrice, targetPrice, stop, target, trail, valid };
    }
    // 박스 흐림 · 입력 잠금 · 괄호 금액 · 트레일링 현재 줄
    function renderExit(v, lot, ex) {
        const lockBox = (box, on) => { box.classList.toggle('dis', !on); };
        const lockRow = (row, on, chosen) => { row.classList.toggle('off', on && !chosen); for (const n of row.querySelectorAll('input:not([type=radio]),select,button.step-btn')) if (n.id !== 'trigUp' && n.id !== 'trigDown' && n.id !== 'tgUp' && n.id !== 'tgDown') n.disabled = !(on && chosen); for (const r of row.querySelectorAll('input[type=radio]')) r.disabled = !on; };
        lockBox($('slBox'), v.stopOn);
        const [sp, spc] = $('slBox').querySelectorAll('.mode-row'); lockRow(sp, v.stopOn, v.stopMode === 'price'); lockRow(spc, v.stopOn, v.stopMode === 'pct');
        lockBox($('tpBox'), v.profitOn); $('targetOn').disabled = !v.profitOn; $('trailOn').disabled = !v.profitOn;
        const tOn = v.profitOn && v.targetOn; $('targetSub').classList.toggle('dis', v.profitOn && !v.targetOn);
        const [tp, tpc] = $('targetSub').querySelectorAll('.mode-row'); lockRow(tp, tOn, v.targetMode === 'price'); lockRow(tpc, tOn, v.targetMode === 'pct');
        const trOn = v.profitOn && v.trailOn; $('trailSub').classList.toggle('dis', v.profitOn && !v.trailOn); $('trailMin').disabled = !trOn; $('trailMa').disabled = !trOn;
        const avg = avgOf(lot), vsAvg = p => avg && p ? `(매입단가 ${p >= avg ? '+' : ''}${((p / avg - 1) * 100).toFixed(2)}%)` : '';
        $('stopPriceNote').textContent = v.stopMode === 'price' ? vsAvg(v.trigger) : '';
        $('stopCalc').textContent = v.stopMode === 'pct' && ex.stopPrice ? `(${fmt(ex.stopPrice)}원)` : '';
        $('targetPriceNote').textContent = v.targetMode === 'price' ? vsAvg(v.target) : '';
        $('targetCalc').textContent = v.targetMode === 'pct' && ex.targetPrice ? `(${fmt(ex.targetPrice)}원)` : '';
        // 트레일링 현재 줄(2026-11-28): 서버가 키움 분봉(KRX+NXT 통합)으로 계산한 지금 봉 종가 · 이평. "시:분 현재 종가 < 이평 (차이%)"
        // 시:분은 봉이 아직 만들어지는 중이면 지금 시각, 장이 끝나 봉이 멈췄으면 그 봉이 끝난 시각. '<' · '≧'는 위 줄 '≧'와 같은 가로 위치
        const tv = trOn && trailView && trailView.key === trailKey() ? trailView : null;
        if (tv && tv.bar && tv.close) {
            const hm = t => new Date(t + 9 * 3600000).toISOString().slice(11, 16), label = tv.end > serverNow() ? hm(serverNow()) : hm(tv.end);
            $('trLead').textContent = ''; $('trLead').append(`${label} 현재 `, el('b', {}, fmt(tv.close)));
            // 발동 쪽 부등호: 대주 ≧(종가 ≥ 이평), 현물 ≦(종가 ≤ 이평). 발동 쪽이면 빨강
            const fireSide = SPOT() ? tv.close <= tv.maPrice : tv.close >= tv.maPrice;
            $('trLt').textContent = SPOT() ? (fireSide ? '≦' : '>') : (fireSide ? '≧' : '<'); $('trMa').textContent = fmt(Math.round(tv.maPrice));
            const d = (tv.close / tv.maPrice - 1) * 100; $('trDiff').textContent = `(${d >= 0 ? '+' : ''}${d.toFixed(2)}%)`; $('trDiff').className = fireSide ? 'loss' : 'gain';
        } else { $('trLead').textContent = !trOn ? '' : tv?.error ? tv.error : tv && !tv.bar ? `이평을 낼 봉이 모자랍니다` : '분봉 불러오는 중'; $('trLt').textContent = ''; $('trMa').textContent = ''; $('trDiff').textContent = ''; }
        alignTrail();
    }
    // 트레일링 미리보기 조회: 고른 잔고 · 분봉 · 이평이 바뀌면 바로, 그 밖에는 10초마다(서버는 20초 동안 같은 값을 돌려줌)
    let trailView = null, trailAt = 0, trailBusy = '';
    const trailKey = () => { const lot = currentLot(); return lot ? `${lot.key}|${$('trailMin').value}|${$('trailMa').value}` : ''; };
    async function refreshTrail() {
        const lot = currentLot(), key = trailKey();
        if (!lot || !$('profitOn').checked || !$('trailOn').checked || trailBusy === key) return;
        if (trailView?.key === key && Date.now() - trailAt < 10000) return;
        trailBusy = key; trailAt = Date.now();
        try { const d = await api('GET', `/trail-preview?lotKey=${encodeURIComponent(lot.entry ? entryAcct() + '|entry' : lot.rawKey)}&code=${encodeURIComponent(lot.code)}&min=${$('trailMin').value}&ma=${$('trailMa').value}`, undefined, lot.side); trailView = { key, ...d }; }
        catch (error) { trailView = { key, error: error.message }; }
        finally { if (trailBusy === key) trailBusy = ''; }
        if (trailKey() === key) updateForm();
    }
    function alignTrail() {
        const lead = $('trLead'), lt = $('trLt'); lead.style.width = '';
        if (!lt.textContent || !lead.offsetParent) return;
        const a = $('trOp').getBoundingClientRect(), b = lt.getBoundingClientRect();
        lead.style.width = Math.max(0, lead.getBoundingClientRect().width + (a.left + a.width / 2) - (b.left + b.width / 2)) + 'px';
    }
    addEventListener('resize', alignTrail);
    // 감시가 한 호가씩(2026-11-23): 화살표 버튼 · 칸에서 키보드 ↑ ↓. 빈 칸이면 현재가 기준(↑ 현재가 위 첫 호가, ↓ 현재가)
    function stepTrigger(dir) {
        const lot = currentLot(), v = num($('trigger').value), p = v || lot?.price || 0; if (!p) return; triggerAuto = false;
        const up = lot?.upper || 0, floor = Math.max(1, lot?.lower || 0);
        let next = v ? (dir > 0 ? tickUp(v, lot?.etf) : tickDown(v, lot?.etf)) : (dir > 0 ? tickUp(p, lot?.etf) : floorTick(p, lot?.etf));
        if (up && next > up) next = up; if (next < floor) next = floor; // 범위 밖 값에서 누르면 가까운 끝으로
        $('trigger').value = fmt(next);
        updateForm();
    }
    $('trigger').addEventListener('input', () => { triggerAuto = false; });
    // 목표가 한 호가씩(감시가와 같은 규칙, 빈 칸이면 현재가 기준) · % 0.5%p씩
    function stepTarget(dir) {
        const lot = currentLot(), v = num($('targetPrice').value), p = v || lot?.price || 0; if (!p || $('targetPrice').disabled) return;
        const up = lot?.upper || 0, floor = Math.max(1, lot?.lower || 0);
        let next = v ? (dir > 0 ? tickUp(v, lot?.etf) : tickDown(v, lot?.etf)) : (dir > 0 ? tickUp(p, lot?.etf) : floorTick(p, lot?.etf));
        if (up && next > up) next = up; if (next < floor) next = floor;
        $('targetPrice').value = fmt(next); updateForm();
    }
    $('tgUp').addEventListener('click', () => stepTarget(1)); $('tgDown').addEventListener('click', () => stepTarget(-1));
    $('targetPrice').addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepTarget(e.key === 'ArrowUp' ? 1 : -1); } });
    $('targetPrice').addEventListener('blur', () => { const n = num($('targetPrice').value); if (n) $('targetPrice').value = fmt(n); });
    // %: 손절은 +, 목표가는 −로 보인다(0.1~50%). 화살표 ↑는 값을 0.5%p 크게(손절 +3.0 → +3.5, 목표가 -5.0 → -5.5가 아니라 화면 숫자 기준 -4.5)
    // 부호: 대주는 손절 + · 목표가 −, 현물은 손절 − · 목표가 +
    const pctSign = id => (id === 'stopPct') === !SPOT() ? 1 : -1;
    function stepPct(id, dir) {
        const inp = $(id); if (inp.disabled) return; const sign = pctSign(id);
        const shown = sign * (pctNum(inp.value) || (sign > 0 ? 3 : 5)), next = Math.round((shown + dir * 0.5) * 10) / 10;
        const mag = Math.min(50, Math.max(0.5, sign * next)); inp.value = (sign > 0 ? '+' : '-') + mag.toFixed(1); updateForm();
    }
    for (const [id, upId, downId] of [['stopPct', 'slPctUp', 'slPctDown'], ['targetPct', 'tpPctUp', 'tpPctDown']]) {
        $(upId).addEventListener('click', () => stepPct(id, 1)); $(downId).addEventListener('click', () => stepPct(id, -1));
        $(id).addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepPct(id, e.key === 'ArrowUp' ? 1 : -1); } });
        $(id).addEventListener('blur', () => { const n = pctNum($(id).value); if (n) $(id).value = (pctSign(id) > 0 ? '+' : '-') + n.toFixed(1); });
    }
    $('trigUp').addEventListener('click', () => stepTrigger(1));
    $('trigDown').addEventListener('click', () => stepTrigger(-1));
    $('trigger').addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepTrigger(e.key === 'ArrowUp' ? 1 : -1); } });
    // '주' 칸에 남은 가능수량보다 많이 치면 남은 수량으로 바꾼다(2026-11-27 사용자 요청). updateForm보다 먼저 돈다
    $('qtyShares').addEventListener('input', () => { const rem = remainingFor(currentLot(), selectedWatch), n = num($('qtyShares').value); if (rem != null && rem >= 1 && n > rem) $('qtyShares').value = String(rem); });
    // '주' 칸 1주씩(2026-11-27 사용자 요청): 화살표 버튼 · 칸에서 키보드 ↑ ↓. 1주 ~ 남은 가능수량. 빈 칸이면 ↑ 1주, ↓ 남은 수량
    function stepShares(dir) {
        if ($('qtyShares').disabled) return;
        const rem = remainingFor(currentLot(), selectedWatch), max = rem == null ? Infinity : rem, v = num($('qtyShares').value);
        if (!(max >= 1)) return;
        const next = !v ? (dir > 0 ? 1 : max) : Math.min(max, Math.max(1, v + dir));
        if (Number.isFinite(next)) $('qtyShares').value = String(next); updateForm();
    }
    $('sharesUp').addEventListener('click', () => stepShares(1));
    $('sharesDown').addEventListener('click', () => stepShares(-1));
    $('qtyShares').addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepShares(e.key === 'ArrowUp' ? 1 : -1); } });
    for (const id of ['trigger', 'ticks', 'upperLimit', 'fix', 'chasePct', 'qtyPct', 'qtyShares', 'allLots', 'cancelPending', 'stopOn', 'stopPct', 'stopBasis', 'profitOn', 'targetOn', 'targetPrice', 'targetPct', 'targetBasis', 'trailOn', 'trailMin', 'trailMa']) { $(id).addEventListener('input', updateForm); $(id).addEventListener('change', updateForm); }
    for (const r of document.querySelectorAll('input[name="stopMode"], input[name="targetMode"]')) r.addEventListener('change', updateForm);
    for (const id of ['profitOn', 'trailOn', 'trailMin', 'trailMa']) $(id).addEventListener('change', () => { refreshTrail(); });
    for (const r of document.querySelectorAll('input[name="qtyMode"]')) r.addEventListener('change', updateForm);
    $('trigger').addEventListener('blur', () => { const n = num($('trigger').value); if (n) $('trigger').value = fmt(n); });
    $('qtyShares').addEventListener('blur', () => { const n = num($('qtyShares').value); if (n) $('qtyShares').value = String(n); });
    // 손절을 끈 채 조건 추가(2026-11-28 사용자 결정): 오르는 쪽 보호가 없다는 확인 창을 익절 박스 자리에 띄운다(대주창 오른쪽 · 아래 경계 안)
    function askStopOff(lot) {
        const dlg = $('stopOffDlg'), box = dlg.querySelector('.cf'), avg = avgOf(lot);
        $('stopOffText').textContent = SPOT() ? `이 조건은 값이 내리는 쪽을 감시하지 않습니다.${avg ? ` 매입단가 ${fmt(avg)}원 아래로 내려가도 매도하지 않고, 목표가 · 트레일링은 매입단가 위에서만 매도합니다.` : ''}`
            : `이 조건은 값이 오르는 쪽을 감시하지 않습니다.${avg ? ` 매입단가 ${fmt(avg)}원 위로 올라가도 상환하지 않고, 목표가 · 트레일링은 매입단가 아래에서만 상환합니다.` : ''}`;
        dlg.hidden = false;
        const t = $('tpBox').getBoundingClientRect(), f = $('formCard').getBoundingClientRect(), hd = $('formCard').querySelector('.card-hd').offsetHeight, w = box.offsetWidth, h = box.offsetHeight;
        box.style.left = Math.max(8, Math.min(t.left, innerWidth - w - 8)) + 'px';
        box.style.top = Math.max(8, Math.min(Math.max(t.top, f.top + hd + 8), innerHeight - h - 8)) + 'px';
        $('stopOffOk').focus();
        return new Promise(resolve => {
            const done = ok => { dlg.hidden = true; $('stopOffOk').onclick = $('stopOffNo').onclick = dlg.onkeydown = null; resolve(ok); };
            $('stopOffOk').onclick = () => done(true);
            $('stopOffNo').onclick = () => { $('stopOn').checked = true; updateForm(); done(false); $('stopOn').focus(); };
            dlg.onkeydown = e => { if (e.key === 'Escape') done(false); };
        });
    }
    window.__ssExitState = () => exitState(formValue(), currentLot()); // 화면 시험용
    $('addBtn').addEventListener('click', async () => {
        if (entryActive()) return addEntry();
        const lot = currentLot(), v = formValue(), ex = exitState(v, lot);
        if (!v.stopOn && !await askStopOff(lot)) return;
        // 바로 발동할 값이면 확인(대주: 현재가 ≥ 감시가 · ≤ 목표가, 현물: 현재가 ≤ 손절가 · ≥ 목표가)
        const p = lot.price, s = SPOT();
        if (ex.stop && p && (s ? p <= ex.stopPrice : p >= ex.stopPrice) && !confirm(`현재가 ${fmt(p)}이 ${s ? '손절가' : '감시가'} ${fmt(ex.stopPrice)} ${s ? '이하' : '이상'}입니다. 등록하면 바로 발동해 ${ACT()} 주문이 나갈 수 있습니다. 계속할까요?`)) return;
        if (ex.target && p && (s ? p >= ex.targetPrice : p <= ex.targetPrice) && !confirm(`현재가 ${fmt(p)}이 목표가 ${fmt(ex.targetPrice)} ${s ? '이상' : '이하'}입니다. 등록하면 바로 발동해 ${ACT()} 주문이 나갈 수 있습니다. 계속할까요?`)) return;
        act(async () => { const w = await api('POST', '/watches', { lotKey: lot.rawKey, ...v }, lot.side); selectedWatch = w.id; if (w.untilNote) say(w.untilNote); });
    });
    $('editBtn').addEventListener('click', () => act(async () => { const w = await api('PUT', `/watches/${selectedWatch}`, entryActive() ? { ...formValue(), ...entryValue() } : formValue(), selSide()); if (w.untilNote) say(w.untilNote); }));
    $('watchDelAll').addEventListener('change', () => {
        const box = $('watchDelAll'); box.checked = false;
        const ws = shown(state.watches).filter(w => !ACTIVE.includes(w.status));
        if (!ws.length || !confirm(`감시 목록의 ${ws.length}건(처리 중인 건 제외)을 모두 지울까요?`)) return;
        act(() => Promise.all(ws.map(w => api('DELETE', `/watches/${w.id}`, undefined, w.side))));
    });
    $('watchAll').addEventListener('change', () => act(() => Promise.all(SIDES.filter(s => filter === 'all' || filter === s).map(s => api('POST', '/watch-all', { enabled: $('watchAll').checked, acct: acctFilter || undefined }, s)))));
    $('refreshBtn').addEventListener('click', () => act(() => Promise.all(SIDES.map(s => api('POST', '/refresh', undefined, s)))));
    $('resumeBtn').addEventListener('click', () => { if (confirm('영웅문에서 주문을 확인했나요? 다시 쓰면 감시를 켤 수 있습니다(꺼진 건은 직접 켜야 합니다).')) act(() => Promise.all(SIDES.filter(s => states[s]?.halted).map(s => api('POST', '/resume', undefined, s)))); });

    // ---- 유효기간 달력 ----
    const isOpen = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && calendar[d] !== false; };
    function adjust(s, lot) {
        const today = kstDay(serverNow()), maturity = lot?.maturity || '', notes = [];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) s = today;
        if (maturity && s > maturity) { s = maturity; notes.push(`${SPOT() ? '융자' : '대주'} 만기일(${maturity}) 이후라 만기일로 맞췄습니다`); }
        if (s < today) { s = today; notes.push('오늘 이전이라 오늘로 맞췄습니다'); }
        if (!isOpen(s)) { const o = s, d = new Date(s + 'T00:00:00Z'); let g = 0; do d.setUTCDate(d.getUTCDate() - 1); while (!isOpen(d.toISOString().slice(0, 10)) && ++g < 30); s = d.toISOString().slice(0, 10); notes.push(`휴장일(${o})이라 직전 거래일 ${s}로 맞췄습니다`); }
        return { value: s, note: notes.join(' · ') };
    }
    let noteTimer;
    function setUntil(s) {
        if (!String(s || '').trim()) { untilAuto = !selectedWatch; $('until').value = defaultUntil(currentLot()); $('calNote').hidden = true; return; }
        untilAuto = false;
        const a = adjust(String(s).trim(), currentLot()); $('until').value = a.value; $('calNote').textContent = a.note; $('calNote').hidden = !a.note; clearTimeout(noteTimer); if (a.note) noteTimer = setTimeout(() => { $('calNote').hidden = true; }, 6000); }
    // 달력 하나를 주문 유효기간과 진입 유효(2026-12-14)가 같이 쓴다. 진입 유효에는 만기일이 없다.
    const orderCal = { cal: 'cal', btn: 'calBtn', input: 'until', maturity: () => currentLot()?.maturity || '', pick: s => setUntil(s),
        foot: () => `회색: 휴장일 · 취소선: 만기일 이후 · 오늘 이전 · 빨간 테두리: ${SPOT() ? '융자' : '대주'} 만기일. 골라도 자동 조정됩니다.` };
    let enNoteTimer;
    const entryCal = { cal: 'enCal', btn: 'enCalBtn', input: 'enUntil', maturity: () => '', foot: () => '회색: 휴장일 · 취소선: 오늘 이전. 골라도 자동 조정됩니다.',
        pick: s => { const a = adjust(s, null), u = $('enUntil'), note = $('enCalNote'); u.value = a.value; u.dataset.auto = '0'; note.textContent = a.note; note.hidden = !a.note;
            clearTimeout(enNoteTimer); if (a.note) enNoteTimer = setTimeout(() => { note.hidden = true; }, 6000); updateForm(); } };
    function renderCal(t) {
        const y = calView.getUTCFullYear(), m = calView.getUTCMonth(), first = new Date(Date.UTC(y, m, 1)).getUTCDay(), days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        const today = kstDay(serverNow()), maturity = t.maturity() || '9999-12-31';
        const cal = $(t.cal); cal.textContent = '';
        // 달을 넘길 때 버튼이 새로 그려지므로, 누름이 바깥 누름으로 읽혀 닫히지 않게 전파를 막는다.
        const move = d => e => { e.stopPropagation(); calView.setUTCMonth(m + d); renderCal(t); };
        cal.append(el('div', { class: 'hd' }, el('button', { type: 'button', 'aria-label': '이전 달', onclick: move(-1) }, '‹'), `${y}년 ${m + 1}월`, el('button', { type: 'button', 'aria-label': '다음 달', onclick: move(1) }, '›')));
        const grid = el('div', { class: 'grid' });
        ['일', '월', '화', '수', '목', '금', '토'].forEach((n, i) => grid.append(el('span', { style: `color:${i === 0 ? '#B3261E' : i === 6 ? '#1557B0' : '#545E6E'}` }, n)));
        for (let i = 0; i < first; i++) grid.append(el('span'));
        for (let d = 1; d <= days; d++) {
            const s = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, c = [];
            if (!isOpen(s)) c.push('off'); if (s > maturity || s < today) c.push('over'); if (s === $(t.input).value) c.push('sel'); if (s === maturity) c.push('mat');
            grid.append(el('button', { type: 'button', class: c.join(' '), onclick: () => { t.pick(s); closeCal(t); } }, d));
        }
        cal.append(grid, el('div', { class: 'ft' }, t.foot()));
    }
    function openCal(t = orderCal) { const v = /^\d{4}-\d{2}-\d{2}$/.test($(t.input).value) ? $(t.input).value : kstDay(serverNow()); calView = new Date(v.slice(0, 7) + '-01T00:00:00Z'); renderCal(t); $(t.cal).hidden = false; $(t.btn).setAttribute('aria-expanded', 'true'); }
    function closeCal(t) { $(t.cal).hidden = true; $(t.btn).setAttribute('aria-expanded', 'false'); }
    for (const t of [orderCal, entryCal]) $(t.btn).addEventListener('click', e => { e.stopPropagation(); if (!$(t.cal).hidden) { closeCal(t); return; } for (const o of [orderCal, entryCal]) closeCal(o); openCal(t); });
    $('until').addEventListener('change', () => setUntil($('until').value));
    document.addEventListener('click', e => { for (const t of [orderCal, entryCal]) if (!$(t.cal).hidden && !$(t.cal).contains(e.target) && !$(t.btn).contains(e.target)) closeCal(t); });
    async function loadCalendar() {
        try {
            const from = kstDay(serverNow()), to = new Date(Date.parse(from) + 120 * 86400000).toISOString().slice(0, 10);
            await ready;
            const r = await fetch(`/api/trading-session/calendar?from=${from}&to=${to}`, { credentials: 'same-origin', headers: auth() });
            if (r.ok) calendar = (await r.json()).days || {};
        } catch {}
        autoUntil();
    }

    // ---- 기록 창 ----
    async function showLog(id) {
        try {
            const { watch: w0, log } = await api('GET', `/watches/${id}/log`, undefined, state.watches.find(x => x.id === id)?.side || side), w = { ...w0, side: state.watches.find(x => x.id === id)?.side || side };
            $('logTitle').textContent = `처리 기록 · ${w.name} ${w.code}`;
            $('logSub').textContent = `${isSpot(w) ? '현물' : '대주'} · ${w.loanDt ? '대출일 ' + w.loanDt : '현금'} · ${condLabel(w)} · ${methodText(w)} · ~${w.until} · 상태 ${w.status}`;
            const list = $('logList'); list.textContent = '';
            for (const e of log) list.append(el('div', { class: 'lr' }, el('span', { class: 't' }, new Date(e.at + 9 * 3600000).toISOString().slice(5, 19).replace('T', ' ')), el('span', { class: 'k' }, e.kind), el('span', {}, e.text)));
            if (!log.length) list.append(el('div', { class: 'lr' }, el('span'), el('span'), el('span', { class: 'muted' }, '기록이 없습니다')));
            const orders = w.orders || [], filled = orders.reduce((s, o) => s + (o.filled || 0), 0), total = orders.reduce((s, o) => s + o.qty, 0);
            const prices = orders.flatMap(o => o.fillPrices || []), avg = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : 0;
            const sum = $('logSum'); sum.textContent = '';
            const item = (k, v) => el('div', {}, el('span', {}, k), el('b', {}, v));
            sum.append(item('체결', total ? `${fmt(filled)}/${fmt(total)}주` : '-'), item(isSpot(w) ? '평균 매도가(참고)' : '평균 상환가(참고)', avg ? fmt(avg) : '-'),
                item('발동가 대비', avg && w.firePrice ? `${avg - w.firePrice >= 0 ? '+' : ''}${fmt(avg - w.firePrice)}원` : '-'), item('정정', `${orders.reduce((s, o) => s + (o.attempts || 0), 0)}회`));
            $('logModal').hidden = false; $('logModal').querySelector('[data-close]').focus();
        } catch (error) { say(error.message); }
    }

    // ---- 정책 전체(창 제목 옆 i) ----
    // 엔진 시간표(2026-11-24 사용자 요청: 거래소 · 접수 · 체결 가능 여부를 한 표로). 칸의 ○ △ × ?는 색으로 구분한다
    const TIMETABLE = [
        ['시간', 'KRX', 'NXT', 'SOR', '판정(현재가)', '엔진 주문'],
        ['08:00~08:50', '접수 × 장개시전 (11/25)', '접수 ○ · 체결 ○ (11/20)', '접수 ○ (11/25) · 체결 ○ → NXT (11/30)', 'NXT 체결가', 'NXT (비대상은 09:00 대기)'],
        ['08:50~09:00', '접수 ○ (11/25) · 체결 △ 09:00', '접수 × 휴장 (11/25)', '접수 ○ (11/25) · 체결 △ 09:00', '판정 안 함', '보류'],
        ['09:00~15:20', '접수 ○ · 체결 ○ (11/19)', '접수 ○ · 체결 ○', '접수 ○ · 체결 ○ (11/20)', 'KRX · NXT 체결가(09:00:30 전에는 KRX 시가 뒤 KRX만)', 'SOR (비대상은 KRX)'],
        ['15:20~15:30', '접수 ○ · 체결 △ 15:30 (11/20)', '접수 × 휴장 (11/25)', '접수 ○ (11/25) · 체결 △ 15:30', '판정 안 함(2026-12-17: 예상체결가 호가는 의미 없음)', '판정 · 주문 안 함(이미 낸 주문은 정정 안 함)'],
        ['15:30~15:40', '접수 × · 체결 ×', '접수 ○ · 체결 △ 15:40 (11/24)', '접수 ○ (11/25) · 체결 △ 15:40 → NXT (11/27)', '판정 안 함(2026-12-17)', '판정 · 주문 안 함(이미 낸 주문은 정정 안 함)'],
        ['15:40~16:00', '접수 × 장종료 (11/24)', '접수 ○ · 체결 ○', '접수 ○ · 체결 ○ → NXT (11/25)', 'NXT 체결가', 'NXT (비대상은 16:00 대기)'],
        ['16:00~20:00', '접수 ○ · 체결 ○ (11/25)', '접수 ○ · 체결 ○ (11/23)', '접수 ○ · 체결 ○ → NXT (11/25)', 'KRX · NXT 체결가', 'SOR (비대상은 KRX)'],
        ['20:00~08:00', '×', '×', '×', '감시 정지', '주문 안 함']
    ];
    const MARKS = { '○': 'mk-ok', '△': 'mk-wait', '×': 'mk-no', '?': 'mk-unk' };
    const marked = t => String(t).split(/([○△×?])/).filter(Boolean).map(p => MARKS[p] ? el('span', { class: 'mk ' + MARKS[p] }, p) : p);
    // 주문 거래소 설명(2026-12-18 사용자 요청: 주문 거래소 줄의 i를 주문창 i(정책)에 합침). 표는 그대로 유지한다. 대주 · 현물 정책에 같이 들어간다.
    const EXCHANGE = [
        ['주문 거래소 · 엔진 시간표 (평일, 대주상환 기준)', ["시간대별로 자동 선택합니다. 정규장 · 16:00 뒤 애프터마켓 주문은 SOR로 냅니다(키움이 KRX · NXT 중 유리한 곳으로 보냄, NXT 비대상 종목은 KRX). NXT 비대상 종목은 NXT 시간에는 주문하지 않고 KRX가 열릴 때까지 기다립니다.", '○ 됨 · △ 접수만 받고 정해진 시각에 한꺼번에 체결 · × 안 됨 · ? 아직 시험 안 함. 괄호는 실계좌로 확인한 날짜', '2026-09-14 KRX 시간 개편(KRX 애프터마켓 16:00~20:00, 대주 09:00~20:00) 기준입니다'],
            TIMETABLE, ['SOR 정정은 아직 실제로 해 보지 않았습니다'], true],
        ["장 시작 · 종가 단일가 (2026-12-02 실계좌 시험 · 측정 · 결정)", ["09:00~09:00:30: KRX 시가 단일가(끝나는 시각이 30초 안에서 무작위)라 접수한 주문을 정정하지 않고 기다립니다. 내 주문이 체결되거나 KRX 시가가 생기면 시가가 정해진 것으로 보고 바로 정정합니다. 09:00 정각 SOR 주문 두 건이 09:00:21 · 09:00:27에 체결됐습니다. 이 30초에는 감시 판정도 KRX 시가가 정해진 뒤의 KRX 체결가로만 합니다(NXT는 08:50 프리마켓 마지막가라 빼고 09:00:30부터 다시 봄).", "15:20~15:30: KRX 종가 단일가라 접수한 주문을 정정하지 않고 기다립니다(12/03 시험: 7초 만에 정정 3회를 다 씀). 15:30에 남으면 NXT · 16:00 KRX로 다시 낼 때 정정 횟수를 새로 셉니다.", "15:20~15:30: KRX 종가 단일가라 판정 · 주문하지 않습니다(2026-12-17 사용자 결정: 15:21~15:29 예상체결가로 청산된 일이 있었고 이 구간은 의미 없는 호가가 많습니다). 예상체결가도 조회하지 않습니다."]],
        ["장 마감 뒤 (2026-11-24 · 25 실계좌 시험 · 결정)", ["15:30~15:40: NXT 애프터 단일가라 새로 판정 · 주문하지 않습니다(2026-12-17). 이미 낸 주문은 15:40 단일가로 체결되고 15:40 전에는 정정하지 않습니다(SOR 주문도 NXT로 가 15:40에 체결, 11/27 확인).", "15:40~16:00: KRX는 \"장종료되었습니다\"로 거부해 NXT로만 냅니다. 16:00~20:00: KRX · NXT 체결을 모두 보고 SOR로 냅니다.", "정규장 · 종가 단일가 주문이 15:30 마감으로 없어지면 NXT 종목은 NXT로(15:30~15:40은 미리 접수), NXT 비대상은 16:00에 KRX로 다시 냅니다.", "11/25 체결 시험에서 장 마감 뒤 SOR 주문은 2번 모두 NXT에서 체결됐습니다(16:10은 KRX 매도호가 6,890보다 싼 NXT 6,760으로 감). 11/30 08:20 프리마켓 SOR 주문도 NXT에서 체결됐습니다(NXT 틱 08:20:06 7,130 1주와 일치). 키움 조회에는 거래소가 \"SOR\"로만 나옵니다. NXT는 08:50~09:00 · 15:20~15:30에 신규 주문을 받지 않습니다. ETF · ETN은 KRX 애프터마켓 대상이 아닙니다. 수능일 같은 특수 시간표는 아직 반영하지 않습니다."]]
    ];
    const POLICY = [
        ['쓰는 키움 API (2026-11-19 · 20 실계좌 시험으로 확인)', ['대주 잔고: kt00018 개별 조회(대출일별 행 · 가능수량), 만기일은 ka10085', '상환 주문: kt10006에 신용구분 77(대주상환) · 대출일. 공식 명세에 없는 값이라 접수마다 "+상환대주"를 확인합니다. KRX · NXT 접수 · 체결 확인', '정정 kt10008 · 취소 kt10009 · 접수 확인 ka10075 · kt00009, 시세 조회 ka10001 · 호가 ka10004 · 단일가 예상체결가 ka10007(12/02)', '대주매도(진입)는 API에서 막혀 있어 영웅문에서 합니다. 일반 매수(kt10000)는 대주를 갚지 않아 쓰지 않습니다']],
        ['실시간 (VI 모니터와 공용 연결)', ['키움 웹소켓은 앱키당 하나만 열 수 있어(새 연결이 기존 연결을 끊음), VI 모니터의 연결 하나에 대주 감시 종목 체결(0B)과 주문체결 · 잔고(00 · 04)를 함께 등록합니다', '실시간이 붙어 있으면 체결이 올 때마다 바로 판정하고 조회는 5초 간격 보조, 끊기면 1초 조회로 감시합니다. 위쪽 "실시간 on · off" 표시로 상태를 봅니다', '주문을 낸 뒤의 접수 확인("+상환대주" · 신용 77)과 체결 확인도 내 주문체결 이벤트(00)로 바로 합니다. 조회(접수 1초 · 체결 3초)는 이벤트를 놓쳤을 때의 보조입니다', '충돌하면 대주가 우선입니다: 대주 실시간 등록이 거부되면 VI 등록을 해지하고 대주를 다시 등록합니다', 'VI 모니터를 켜지 않는 서버(오라클)는 조회만으로 감시합니다']],
        ['확인 주기 (서로 다른 세 가지)', ['발동 판정 · 주문 뒤 확인 · 기록 주기는 서로 다릅니다'],
            [['주기', '무엇을 하나', '언제 돌아가나'],
             ['실시간 체결(0B) · 5초 조회(실시간이 끊기면 1초)', '발동 판정용 현재가 확인. 0B는 그 종목에서 누가 사고팔든 체결이 날 때마다 오고, 5초 조회는 실시간을 놓쳤을 때의 보조', '감시중일 때'],
             ['내 주문체결(00) · 3초 조회', '주문 뒤 접수 · 체결 확인. 00은 내 주문이 접수 · 체결 · 정정 · 취소될 때만 오고 바로 반영, 3초 조회는 보조. 덜 체결됐으면 3초마다 미체결 정정(최대 3회)을 결정', '주문을 낸 뒤'],
             ['30초 기록', '확인용 기록 파일 남기기(감시 건의 마지막 판정 · 실시간 수신 건수). 판정 · 주문과는 무관. 파일은 당일 것만 두고 지난 날짜는 지웁니다', '감시 건이 있을 때만']]],
        ['계좌 (2026-11-21)', ['키움 계좌마다 앱키를 따로 둡니다(기본 앱키 계좌 · 끝자리 28 계좌). 두 계좌의 대주 잔고 · 감시 건을 한 화면에 함께 보여 주고, 계좌가 둘 이상이면 종목 코드 옆에 계좌번호 뒤 4자리(예: 0328)를 붙입니다', '잔고 조회 · 대주상환 주문 · 정정 · 취소 · 미체결 확인은 그 잔고 행(감시 건)의 계좌 앱키로 합니다. 다른 계좌로 주문이 나가지 않습니다', '실시간도 계좌마다 그 계좌 앱키의 웹소켓으로 받습니다(웹소켓은 앱키당 하나). 기본 계좌는 VI 모니터와 공용 연결, 끝자리 28 계좌는 자기 연결로 감시 종목 체결(0B)과 그 계좌의 주문체결(00)을 받아 바로 판정 · 확인합니다. 위쪽 "실시간 on"은 계좌마다 그 계좌가 붙어 있을 때 켜집니다', '잔고 칸의 계좌 고르기는 보기만 바꿉니다. 전체 감시 체크는 지금 보고 있는 계좌(전체 계좌면 모두)에 적용됩니다', '안전장치로 감시가 멈추면 그 계좌만 멈춥니다']],
        ['감시 단위', ['잔고에서 고른 한 행(종목 + 대출일)만 감시합니다', '그 행이 대주 잔고에서 사라지면(영웅문 등에서 모두 갚음) 주문 전 건(감시중 · 중지 · 만료)은 1분 넘게 계속 없을 때 목록에서 저절로 지워집니다. 주문이 나간 건과 체결완료 등 끝난 건은 결과를 보도록 남습니다(2026-11-29)', '"다른 대출일 묶음도 함께 상환"(기본 꺼짐)을 켜면 같은 종목의 모든 대출일을 대출일별로, 만기가 가까운 것부터 상환합니다']],
        ['발동 조건 (2026-11-28)', ['익절 · 손절 중 켠 것이 먼저 맞는 쪽으로 상환합니다. 각자 자기 조건만 봅니다', '손절: 현재가 ≧ 감시가. 원으로 넣거나, 매입단가(공매도단가) · 등록 시 현재가 대비 +%로 넣습니다(호가단위로 올림해 저장)', '익절 목표가: 현재가 ≦ 목표가. 원 또는 매입단가 · 등록 시 현재가 대비 −%(호가단위로 내림해 저장)', '익절 트레일링 스탑: KRX+NXT 통합 N분봉이 끝난 순간 종가 ≧ M이평(단순)이면 그때 현재가 기준으로 상환. 등록(다시 켠) 뒤 처음 끝나는 봉부터 보고, 봉 종가가 매입단가 이상이면 상환하지 않습니다(그 구간은 손절 조건만, 손절을 껐으면 아무것도 안 함)', '어느 조건으로 발동해도 주문은 같습니다(체결가 +틱 지정가 · 미체결 추격 정정 · 수량)', '현재가를 어느 거래소 체결가로 판정하는지는 아래 시간표의 "판정" 칸. 오늘 체결이 없는 값으로는 판정하지 않습니다', '등록할 때 이미 조건을 만족하면 확인을 받고, 손절을 끈 채 등록하면 오르는 쪽 보호가 없다는 확인을 받습니다', '예전에 등록한 건은 손절 · 원만 켠 건으로 이어집니다']],
            ...EXCHANGE,
        ['주문 가격 · 수량', ['발동 체결가 + 틱(+1~+10, 기본 +10) 지정가, 상한가를 넘으면 상한가', '상한가 선택칸: 처음부터 상한가로 내고 정정하지 않습니다', '수량: 가능수량의 100% · 100%-1주(기본) · 90~10% 또는 주 수. 드롭다운은 큰 값이 위', '같은 대출일 묶음에 감시 건을 여러 개 둘 수 있습니다(2026-11-24). 가능수량은 다른 감시 건(감시중 · 중지)에 이미 할당한 수량을 뺀 남은 수량이고, %는 등록할 때 남은 수량 기준 주 수로 정해집니다. 예: 10주 중 60%(6주) 등록 뒤 다음 건의 100%는 4주. 감시 목록에는 6주 (60%), 4주 (40%)처럼 보유수량 대비로 보입니다']],
        ['미체결 추격 한도 (기본 켜짐)', ['3초 간격 최대 3회: 1회 그때 매도1호가 + 틱, 2회 매도1호가 + 틱 × 2, 3회 추격 한도 가격', '추격 한도: 발동가 대비 1~10%(기본 10%). 처음 주문과 모든 정정가는 한도 · 상한가를 넘지 않습니다', '끄면 정정하지 않고 미체결을 알리기만 합니다. 3회 뒤에도 남으면 한도 가격 주문을 둡니다']],
        ['동일종목 미체결 상환 취소 후 주문 (기본 켜짐)', ['미체결 대주상환 주문이 있으면 가능수량이 0이라 거부되므로, 발동 때 먼저 취소합니다']],
        ['유효기간', ['기본 등록일 + 1개월. 만기일 이후 → 만기일, 오늘 이전 → 오늘, 휴장일 → 직전 거래일로 자동 조정', '마지막 날 20:00에 만료되고, 만료 건은 연장 뒤 다시 켭니다']],
        ['서버가 꺼졌다 켜질 때', ['감시하던 건은 서버가 켜지자마자 저장된 조건으로 자동으로 다시 감시합니다. 따로 켤 필요가 없습니다. 상태별 동작은 아래와 같습니다.'],
            [['꺼질 때 상태', '켜진 뒤 동작'],
             ['감시중', '그대로 감시를 이어 갑니다. 첫 판정에서 이미 감시가 이상이면 바로 발동합니다.'],
             ['중지(체크 끔), 전체 중지', '그대로 유지합니다.'],
             ['주문이 나간 상태(주문접수 · 정정중 · 미체결)', '주문번호로 체결 추적과 정정을 이어 갑니다. 새 주문은 내지 않습니다.'],
             ['"발동"을 기록했지만 주문 전에 꺼짐', '주문이 나갔는지 알 수 없어 다시 발동하지 않습니다. "확인 필요"로 바꾸고 감시를 끕니다. 영웅문에서 확인한 뒤 조건을 고치면 다시 쓸 수 있습니다.'],
             ['꺼진 사이 유효기간이 지남', '첫 판정에서 "만료"로 바뀝니다.']],
            ['꺼져 있던 동안의 시세는 볼 수 없습니다. 그사이 감시가를 넘었다가 다시 내려왔다면 발동하지 않습니다.']],
        ['안전장치 · 기록', ['발동은 한 번만: 주문 전에 "발동"을 파일에 기록합니다', '주문 직전에 잔고를 다시 조회합니다', '접수 3초 안에 "+상환대주"가 확인되지 않으면 즉시 취소하고 전체 감시를 멈춥니다(빨간 띠, "확인했습니다"를 눌러야 닫힘)', '발동 · 주문 · 정정 · 체결 · 감시 켬/끔은 바로 저장하고, 30초마다 감시 건의 마지막 판정 · 실시간 수신 건수를 확인용으로 따로 남깁니다(발동 시점과는 무관)', '자동 주문은 SHORT_STOPLOSS=on인 서버에서만 냅니다(지금은 로컬 PC만). 관리자 계정만 이 창을 쓸 수 있습니다']],
        ['화면', ['탭은 "잔고" 하나이고 현물 · 대주 · 신용(융자)을 한 표에 보여 줍니다(2026-12-05). 대주 행은 옅은 파랑 · 이름 앞 /, 신용 행은 옅은 빨강 · 이름 앞 *. 잔고와 감시 목록 사이 띠를 끌어 높이를 바꿉니다. 감시 목록 판정 · 결과 끝에 매입단가 대비 손익률(+/-, 소수 첫째 자리)이 붙습니다', '처음 창 크기는 1304×880(2026-11-28 1220×840, 2026-11-29 탭 줄만큼 880, 2026-12-02 금액 열만큼 폭 1304. 창이 이보다 좁거나 설정란이 넘치면 열 때 그만큼 창을 늘림). 잔고 · 감시 건이 늘면 각 칸 안에서만 스크롤되고, 열 너비도 고정입니다', '안내 문구(주황)와 전체 중지 띠(빨강)는 맨 위 띠 아래에 겹쳐 뜨고 "확인"을 눌러야 닫힙니다. 아래 칸을 밀지 않습니다', '감시 체크박스: 켜면 감시, 끄면 중지(실시간 등록도 해지) · 전체 감시 체크박스', '판정 · 결과: 감시 중이면 마지막 판정 시세, 주의가 필요하면 그 이유, 끝났으면 한 줄 결과 · 기록: 처리 과정 전체']],
        ['아직 시험하지 않은 것', ['시간표의 ? 칸(장 전 08:00~08:50 SOR 체결 거래소), SOR 정정, 여러 대출일 동시 상환, VI 중 접수, ETF 실계좌 주문 · ETN 호가단위, 대주 우선으로 VI 등록을 해지하는 경우']]
    ];
    // 현물 탭 정책(2026-11-29 사용자 결정). 시간표 · 확인 주기 · 계좌 · 서버 재시작 동작은 대주와 같다
    const SPOT_POLICY = [
        ['현물 (2026-11-29, 2026-12-05 잔고 탭으로 합침)', ['대주와 같은 화면 · 같은 엔진이고, 진입 · 청산 방향만 반대입니다. 진입(매수)은 영웅문에서 하고, 이 창은 보유분 매도 청산만 합니다', '탭은 "잔고" 하나이고 현물 · 대주 · 신용(융자) 보유분을 한 표에 보입니다. 대주 행은 옅은 파랑 · 이름 앞 /, 신용 행은 옅은 빨강 · 이름 앞 *입니다. 위 전체 · 현물 · 대주로 보일 종류를 고르고, 행을 누르면 설정란이 그 행의 방향으로 바뀝니다', '잔고와 감시 목록 사이 띠를 끌면 두 칸의 높이를 바꿀 수 있습니다(두 번 누르면 반반)']],
        ['잔고', ['키움 kt00018 개별 조회. 현금 보유분(미수 포함)은 종목마다 한 줄, 신용매수(융자) 보유분은 대출일마다 한 줄. 대주 행은 같은 표에서 옅은 파랑으로 구분합니다', '미수는 키움이 종목별로 주지 않아(종목 행에 미수 항목 없음, 2026-11-29 확인 · 2026-12-18 원본 응답 재확인) 종목 행에는 미수 표시를 붙이지 않고, 잔고 제목 옆에 계좌 단위 "계좌번호 당일 미수금 · D+1 미수금 · D+2 미수금" 금액만 보입니다(당일 = kt00005 현금미수금, D+1 · D+2 = 예수금이 마이너스인 금액)', '융자 만기일 · 신용이자는 ka10085. 평가손익에서 신용이자를 뺍니다']],
        ['발동 조건', ['손절: 현재가 ≦ 손절가(KRX · NXT 중 낮은 체결). %는 기준가 × (1 − %)를 호가 내림', '익절 목표가: 현재가 ≧ 목표가(높은 체결). %는 기준가 × (1 + %)를 호가 올림. 기본값 매입단가 +3%', '익절 트레일링: KRX+NXT 통합 N분봉 종가 ≦ M이평이고 종가 > 매입단가일 때(매입단가 이하는 손절 조건에 맡김)', '각자 자기 조건만 봅니다. 손절을 끄면 내리는 쪽은 아무도 보지 않습니다(조건 추가 때 확인)']],
        ['주문', ['현금 보유분: 일반 매도 kt10001(정정 kt10002 · 취소 kt10003). 융자 보유분: 신용 매도 kt10007 신용구분 33 · 대출일(정정 kt10008 · 취소 kt10009)', '가격: 발동 체결가 − 틱(기본 −10틱) 지정가, 하한가보다 낮으면 하한가. 하한가로를 켜면 처음부터 하한가', '미체결 추격: 3초 간격 최대 3회 아래로(매수1호가 − 틱, − 틱×2, 한도). 한도 = 발동가 × (1 − %)를 호가 올림, 하한가 이상', '접수 3초 안에 매도(대주매도가 아닌 것)로 확인되지 않으면 즉시 취소하고 현물 감시를 모두 멈춥니다', '동일종목 미체결 매도 취소 후 주문(기본 켜짐): 영웅문에서 낸 매도 주문도 취소합니다', '주문 거래소 · 시간표는 대주 탭과 같습니다(KRX · NXT가 함께 열리면 SOR, 한쪽만 열리면 그 시장)']],
        ['자동 주문 스위치', ['서버 설정 SPOT_STOPLOSS=on인 서버에서만 현물 매도 주문을 냅니다(대주 SHORT_STOPLOSS와 따로). 오라클은 켜고 로컬은 끕니다', '관리자 계정(초기 관리자 하나)만 쓸 수 있습니다']],
        ['잔고에서 사라진 건', ['현금은 그 종목, 융자는 그 대출일 묶음이 잔고에서 1분 넘게 계속 없으면 주문 전 건(감시중 · 중지 · 만료)을 목록에서 지웁니다. 주문이 나간 건과 끝난 건은 직접 지울 때까지 남습니다']],
        ...EXCHANGE,
        ['아직 시험하지 않은 것', ['실계좌 현금 매도 · 융자 매도 접수와 체결, 내 주문체결 실시간(00)에서 매도 주문의 구분 문구. 시험 종목은 사용자가 정합니다']]
    ];
    // 시간대 막대(08:00 NXT · 08:50 보류 · 09:00 정규장 SOR · 15:20 종가 단일가 · 15:30 NXT 애프터 단일가 · 16:00 애프터 SOR · 20:00)
    const exBar = () => el('div', { class: 'exwrap' }, el('div', { class: 'exbar' }, [['nxt', 50, 'NXT'], ['hold', 10, ''], ['krx', 380, '정규장 SOR'], ['close', 10, ''], ['close nxtsingle', 10, ''], ['nxt', 20, ''], ['krx', 240, '애프터 SOR']].map(([c, f, t]) => el('span', { class: c, style: 'flex: ' + f + ' 1 0' }, t))),
        el('div', { class: 'exlabels' }, ['08:00', '09:00', '15:30', '16:00', '20:00'].map(t => el('span', {}, t))));
    // 항목: [제목, 목록] 또는 [제목, 목록, 표(첫 줄이 머리글), 표 아래 목록]
    function renderPolicy() {
        const b = $('policyBody'); b.textContent = '';
        $('policyTitle').textContent = SPOT() ? '현물 정책' : '대주 정책';
        for (const [title, lines, table, after, bar] of SPOT() ? SPOT_POLICY : POLICY) {
            b.append(el('h3', {}, title), el('ul', {}, lines.map(t => el('li', {}, t))));
            if (bar) b.append(exBar());
            if (table) b.append(el('table', {}, el('thead', {}, el('tr', {}, table[0].map(t => el('th', { scope: 'col' }, t)))), el('tbody', {}, table.slice(1).map(r => el('tr', {}, r.map((t, i) => el(i ? 'td' : 'th', i ? {} : { scope: 'row' }, marked(t))))))));
            if (after) b.append(el('ul', {}, after.map(t => el('li', {}, t))));
        }
    }
    // 항상 위(2026-11-26 사용자 요청): 독립창 앱(WebView2)에 topmost 메시지를 보낸다. 브라우저에서는 감춘다.
    if (window.chrome?.webview) {
        // 기본값 켜짐(2026-12-18 사용자 요청). 사용자가 끄면 그 선택을 이 PC에 기억한다.
        try { $('topmost').checked = localStorage.getItem('ss-topmost') !== 'false'; } catch { $('topmost').checked = true; }
        if ($('topmost').checked) window.chrome.webview.postMessage('topmost:true');
        $('topmost').addEventListener('change', e => { try { localStorage.setItem('ss-topmost', String(e.target.checked)); } catch {} window.chrome.webview.postMessage('topmost:' + e.target.checked); });
        try { $('scaleSync').checked = localStorage.getItem('ss-scale-sync') === 'true'; } catch {}
        $('scaleSync').addEventListener('change', e => { try { localStorage.setItem('ss-scale-sync', String(e.target.checked)); } catch {} if (e.target.checked) { scaleAt = 0; followScale(); } });
    } else $('topmostWrap').hidden = true;
    $('policyBtn').addEventListener('click', () => { renderPolicy(); $('policyModal').hidden = false; $('policyModal').querySelector('[data-close]').focus(); });
    for (const m of document.querySelectorAll('.modal')) {
        m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) m.hidden = true; });
        m.addEventListener('keydown', e => { if (e.key === 'Escape') m.hidden = true; });
    }

    // ---- 설명 풍선: i에 마우스를 올리거나 키보드로 고르면 화면 맨 위에 띄운다(칸 경계에 잘리지 않음) ----
    const floatTip = el('div', { id: 'floatTip', role: 'tooltip' }); document.body.append(floatTip);
    function showTip(tip) {
        const box = tip.querySelector('.tipbox'), btn = tip.querySelector('.i'); if (!box || !btn) return;
        floatTip.innerHTML = box.innerHTML; floatTip.className = box.classList.contains('xwide') ? 'xwide' : box.classList.contains('wide') ? 'wide' : ''; floatTip.style.display = 'block';
        const r = btn.getBoundingClientRect(), w = floatTip.offsetWidth, h = floatTip.offsetHeight, m = 8;
        let left = Math.min(Math.max(m, r.right - w + 8), innerWidth - w - m);
        let top = r.top - h - 8; if (top < m) top = Math.min(r.bottom + 8, innerHeight - h - m);
        floatTip.style.left = Math.round(left) + 'px'; floatTip.style.top = Math.round(Math.max(m, top)) + 'px';
    }
    const hideTip = () => { floatTip.style.display = 'none'; };
    document.addEventListener('mouseover', e => { const t = e.target.closest('.tip'); if (t) showTip(t); });
    document.addEventListener('mouseout', e => { const t = e.target.closest('.tip'); if (t && !t.contains(e.relatedTarget)) hideTip(); });
    document.addEventListener('focusin', e => { const t = e.target.closest('.tip'); if (t) showTip(t); else hideTip(); });
    document.addEventListener('scroll', hideTip, true);

    // ---- 진입(2026-12-05 사용자 결정, docs/KIWOOM_ENTRY_ORDER_POLICY.md): 현물만 · 조건이 맞으면 매수하고 체결되면 아래 청산 조건으로 이어진다 ----
    const EN_OPS = { le: ['≦', '이하'], lt: ['<', '미만'], ge: ['≧', '이상'], gt: ['>', '초과'] };
    const addTicksC = (p, n, etf) => { for (let i = 0; i < n; i++) p += tick(p, etf); return p; };
    for (let i = 10; i >= 1; i--) $('enTicks').append(el('option', { value: i, selected: i === 10 }, `+${i}틱`));
    const entryActive = () => SPOT() && $('enOn').checked;
    let enPct = '+3.0', enPrice = 0, enPriceCode = '', enQuoteSeq = 0, enQuoteAt = 0, enWasActive = false;
    const enPrev = () => enTarget?.prev || 0;
    // 비교에 쓰는 호가 값(서버와 같은 규칙): ≦ · > 는 내림, ≧ · < 는 올림
    function enThreshold(prev) {
        const op = $('enOp').value, raw = EN_MA[$('enCmp').value] ? enMa() : $('enCmp').value === 'price' ? enPrice : prev * (1 + (parseFloat(enPct) || 0) / 100);
        return op === 'le' || op === 'gt' ? floorTick(raw, enTarget?.etf) : ceilTick(raw, enTarget?.etf);
    }
    // 지금 고른 이평의 현재 값(시세를 읽을 때 함께 받는다). 아직 없으면 0
    const enMa = () => (enTarget && enTarget.maCmp === $('enCmp').value && enTarget.ma) || 0;
    const enThr = () => EN_MA[$('enCmp').value] ? (enMa() ? enThreshold(0) : 0) : $('enCmp').value === 'price' ? (enPrice > 0 ? enThreshold(0) : 0) : enPrev() ? enThreshold(enPrev()) : 0;
    // 예상 진입가: 시가 기준은 환산가, 현재가 기준은 지금 현재가(없으면 환산가). 청산 % 미리 보기의 매입단가로 쓴다
    const enEst = () => { const thr = enThr(); return $('enBase').value !== 'price' ? (thr || enTarget?.price || 0) : (enTarget?.price || thr); };
    const enOrderPrice = () => { const ref = enEst(); if (!ref) return 0; const upper = enTarget?.upper || 0; return $('enUpper').checked && upper ? upper : Math.min(addTicksC(ref, +$('enTicks').value || 10, enTarget?.etf), upper || Infinity); };
    function entryLot() {
        const t = enTarget; if (!t) return null;
        return { key: 'entry|' + t.code, rawKey: '', side: 'spot', entry: true, code: t.code, name: t.name, kind: entryCredit() ? 'loan' : 'cash', nxt: t.nxt, etf: t.etf, price: t.price, sellPrice: enEst(), upper: t.upper, lower: t.lower, loanDt: '', maturity: '', acct: entryAcct() };
    }
    // 진입 계좌: 계좌가 하나면 그 계좌, 둘 이상이면 진입 박스의 '계좌' 칸(2026-12-05). 처음에는 잔고 위 계좌 고르기를 따라간다
    const entryAcct = () => accounts().length === 1 ? accounts()[0].id : ($('enAcct').value || '');
    const entryCredit = () => document.querySelector('input[name="enCredit"]:checked')?.value === 'credit';
    function entryValue() {
        const amount = document.querySelector('input[name="enQtyMode"]:checked').value === 'amount', cmpPrice = $('enCmp').value === 'price';
        return { entry: true, code: enTarget?.code || '', acct: entryAcct(), entryCredit: entryCredit(), entryBase: $('enBase').value, entryOp: $('enOp').value, entryCmp: $('enCmp').value, entryPct: cmpPrice ? '' : enPct, entryPrice: cmpPrice ? enPrice : 0,
            entryQtyMode: amount ? 'amount' : 'shares', entryQtyValue: amount ? num($('enAmt').value) : num($('enShares').value), entryTicks: +$('enTicks').value, entryUpper: $('enUpper').checked, entryUntil: $('enUntil').value };
    }
    function entryChanged(w) {
        const v = entryValue();
        if (v.entryBase !== w.base || v.entryOp !== w.op || v.entryCmp !== w.cmp || v.acct && w.acct && v.acct !== w.acct) return true;
        if (v.entryCmp === 'prev') return Math.round((parseFloat(String(v.entryPct).replace(/[^0-9.+-]/g, '')) || 0) * 10) !== Math.round(w.pct * 10);
        return v.entryCmp === 'price' && Math.round(num(v.entryPrice)) !== w.refPrice;
    }
    // 진입 유효기간 기본값: 오늘. 오늘 20:00 뒤이거나 시가 기준인데 오늘 시가가 이미 지났으면 다음 거래일(주말만 건너뜀, 공휴일은 서버가 조정)
    function entryDefaultUntil() {
        const now = serverNow(), today = kstDay(now), k = new Date(now + 9 * 3600000), minutes = k.getUTCHours() * 60 + k.getUTCMinutes();
        const weekend = k.getUTCDay() === 0 || k.getUTCDay() === 6, passed = minutes >= 1200 || (entryBaseIsOpen() && enTarget?.open > 0 && minutes >= 535) || ($('enBase').value === 'nxtopen' && minutes >= 480);
        if (!(passed || weekend)) return today;
        const d = new Date(today + 'T00:00:00Z'); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
        return d.toISOString().slice(0, 10);
    }
    const entryBaseIsOpen = () => $('enBase').value === 'open';
    // 입력 경고(설정란 크기를 바꾸지 않는 겹침 말풍선으로 보인다): 첫 번째 것만
    function entryWarn() {
        if (!entryActive() || !enTarget) return null;
        const t = enTarget, today = kstDay(serverNow()), until = $('enUntil').value.trim(), minutes = new Date(serverNow() + 9 * 3600000).getUTCHours() * 60 + new Date(serverNow() + 9 * 3600000).getUTCMinutes();
        const thr = enThr();
        if (accounts().length > 1 && !entryAcct()) return { anchor: 'enAcct', text: '진입 계좌를 고르세요' };
        if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return { anchor: 'enValid', text: '진입 유효기간은 2026-12-08 같은 날짜로 입력하세요' };
        if (until && until < today) return { anchor: 'enValid', text: '진입 유효기간이 오늘보다 이전입니다' };
        if ((!until || until === today) && minutes >= 1200) return { anchor: 'enValid', text: '오늘 장은 이미 끝났습니다. 진입 유효기간을 다음 거래일 이후로 정하세요' };
        if ($('enBase').value === 'open' && (!until || until === today) && t.open > 0) return { anchor: 'enValid', text: '오늘은 이미 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하면 그날 시가부터 판정합니다' };
        if (EN_MA[$('enCmp').value]) return null; // 이평값은 계속 바뀌어 상하한가 검사를 하지 않는다
        if ($('enBase').value === 'nxtopen' && !t.nxt) return { anchor: 'enBase', text: 'NXT에서 거래하지 않는 종목입니다' };
        if ($('enBase').value === 'nxtopen' && (!until || until === today) && minutes >= 530) return { anchor: 'enValid', text: '오늘은 이미 NXT 시가가 지났습니다. 진입 유효기간을 다음 거래일로 하세요' };
        if (thr && t.upper && thr > t.upper) return { anchor: 'enVal', text: `환산가 ${fmt(thr)}원이 상한가 ${fmt(t.upper)}원보다 높습니다` };
        if (thr && t.lower && thr < t.lower) return { anchor: 'enVal', text: `환산가 ${fmt(thr)}원이 하한가 ${fmt(t.lower)}원보다 낮습니다` };
        return null;
    }
    function entryValid() {
        if (!entryActive()) return true;
        const v = entryValue();
        return !!enTarget && !entryWarn() && (EN_MA[v.entryCmp] ? true : v.entryCmp === 'prev' ? Number.isFinite(parseFloat(enPct)) : enPrice > 0) && v.entryQtyValue >= 1;
    }
    // 겹침 말풍선 위치: 설정란 왼쪽 바깥(그 칸과 같은 높이), 자리가 없으면 그 칸 바로 위(설정란을 가리지 않는 쪽을 먼저)
    function placeFloat(n, anchor) {
        if (!n || n.hidden || !anchor) return;
        const r = anchor.getBoundingClientRect(), f = $('formCard').getBoundingClientRect(), w = n.offsetWidth, h = n.offsetHeight;
        if (f.width > 0 && f.left - w - 14 >= 8) { n.style.left = Math.round(f.left - w - 14) + 'px'; n.style.top = Math.round(Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2))) + 'px'; }
        else { n.style.left = Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8))) + 'px'; n.style.top = Math.round(Math.max(8, r.top - h - 8)) + 'px'; }
    }
    function placeWarns() {
        placeFloat($('qtyNote'), $('qtyShares').closest('.row'));
        if ($('chaseNote').classList.contains('warnfloat')) placeFloat($('chaseNote'), $('chasePct').closest('.row'));
        placeFloat($('enWarn'), enWarnAnchor ? $(enWarnAnchor) : null);
    }
    let enWarnAnchor = '';
    addEventListener('resize', placeWarns); $('formCard').addEventListener('scroll', placeWarns);
    // 문장: "KRX 시가가 74,100원(전일종가 72,000 +3.0%) 이하이면 매수"
    function renderEntrySentence() {
        const c = $('enCalc'); c.textContent = ''; c.title = '';
        if (!enTarget) { c.append(el('span', { class: 'muted' }, '종목을 고르면 조건이 문장으로 보입니다')); return; }
        const op = $('enOp').value, price = $('enCmp').value === 'price', thr = enThr(), who = EN_BASE[$('enBase').value] + '가';
        const ma = EN_MA[$('enCmp').value];
        if (ma) { c.append(`${who} `, el('span', { class: 'muted' }, thr ? `${ma}(지금 ${fmt(thr)}원)` : `${ma}(${enTarget.maCmp === $('enCmp').value && enTarget.maNote ? enTarget.maNote : '읽는 중'})`), ` ${EN_OPS[op][1]}이면 매수`); c.title = c.textContent; return; }
        if (!thr) { c.append(el('span', { class: 'muted' }, price ? '기준 가격을 입력하세요' : '전일종가를 읽는 중')); return; }
        const ref = price ? `전일종가 대비 ${(enPrev() ? ((thr / enPrev() - 1) * 100) : 0) >= 0 ? '+' : ''}${(enPrev() ? (thr / enPrev() - 1) * 100 : 0).toFixed(1)}%` : `전일종가 ${fmt(enPrev())} ${parseFloat(enPct) >= 0 ? '+' : ''}${(parseFloat(enPct) || 0).toFixed(1)}%`;
        c.append(`${who} ${fmt(thr)}원`, el('span', { class: 'muted' }, price && !enPrev() ? '' : `(${ref})`), ` ${EN_OPS[op][1]}이면 매수`);
    }
    function renderEntry() {
        const box = $('enBox'), on = $('enOn').checked && SPOT();
        box.classList.toggle('off', !on);
        { const list = accounts(), sel = $('enAcct'), sig = JSON.stringify(list.map(a => [a.id, a.account])); $('enAcctWrap').hidden = list.length < 2;
          if (sel.dataset.sig !== sig) { const keep = sel.value; sel.textContent = ''; sel.append(el('option', { value: '' }, '계좌 선택'), ...list.map(a => el('option', { value: a.id }, acct8(a.account)))); sel.dataset.sig = sig; sel.value = list.some(a => a.id === keep) ? keep : (acctFilter || ''); }
          if (!sel.value && acctFilter && list.some(a => a.id === acctFilter) && !sel.dataset.touched) sel.value = acctFilter; }
        $('enFrom').textContent = kstDay(serverNow()) + ' ~';
        { const u = $('enUntil'); if (!selectedWatch && (!u.value || u.dataset.auto === '1')) { u.value = entryDefaultUntil(); u.dataset.auto = '1'; } } // 진입 유효기간 기본값: 오늘 하루. 오늘 장이 끝났거나 시가 기준인데 오늘 시가가 이미 지났으면 다음 거래일(손으로 고치면 그 값을 둔다)
        const amount = document.querySelector('input[name="enQtyMode"]:checked').value === 'amount';
        $('enAmt').disabled = !amount; $('enShares').disabled = amount;
        const p = enOrderPrice(), n = amount && p ? Math.floor(num($('enAmt').value) / p) : 0; $('enQtyCalc').textContent = amount && n >= 1 ? `약 ${fmt(n)}주` : '';
        renderEntrySentence();
        const op = $('enOp').value;
        $('enSum').textContent = enTarget ? `${enTarget.name} ${EN_BASE[$('enBase').value]} ${EN_OPS[op][0]} ${EN_MA[$('enCmp').value] ? EN_MA[$('enCmp').value] : $('enCmp').value === 'price' ? fmt(enPrice) + '원' : '전일종가 ' + enPct + '%'} · ${amount ? fmt(num($('enAmt').value)) + '원' : fmt(num($('enShares').value)) + '주'} · ${$('enUpper').checked ? '상한가' : '+' + $('enTicks').value + '틱'}` : '종목을 고르면 요약이 보입니다';
        const w = entryWarn(); enWarnAnchor = w?.anchor || ''; $('enWarn').textContent = w?.text || ''; $('enWarn').hidden = !w; placeFloat($('enWarn'), w ? $(w.anchor) : null);
        for (const o of [$('stopBasis'), $('targetBasis')]) o.querySelector('option[value="avg"]').textContent = on ? '진입 평균체결가' : '매입단가';
        if (on !== enWasActive) { enWasActive = on; if (!on) { const lot = state?.lots.find(l => l.key === selectedLot); fillLotInfo(lot || null); } }
        if (on) fillEntryInfo();
    }
    function fillEntryInfo() {
        // 설정란 맨 위 종목 줄이 자동완성 입력 칸이 된다(입력 중에 줄을 다시 그리지 않도록 한 번만 만들고 거래소 표시만 갈아 끼운다)
        const name = $('fName'), wrap = $('enAcWrap'), t = enTarget;
        if (wrap.parentNode !== name) { name.textContent = ''; name.append(el('span', { id: 'enBadges' }), wrap); }
        const b = $('enBadges'), key = t ? t.code + (t.nxt ? '1' : '0') : ''; if (b.dataset.key !== key) { b.textContent = ''; if (t) b.append(badges(t.nxt)); b.dataset.key = key; }
        if (!t) { $('fLot').textContent = '진입 종목을 고르세요'; $('fAcct').textContent = acct8(accounts().find(a => a.id === entryAcct())?.account) || '-'; return; }
        const held = (state?.lots || []).filter(l => l.side === 'spot' && l.code === t.code && l.kind === (entryCredit() ? 'loan' : 'cash') && (!entryAcct() || l.acct === entryAcct())).reduce((a, l) => a + l.qty, 0);
        $('fLot').textContent = `${held ? (entryCredit() ? '융자 ' : '보유 ') + fmt(held) + '주' : (entryCredit() ? '융자 보유 없음' : '보유 없음')} · 매입단가 = 진입 평균체결가${enEst() ? '(예상 ' + fmt(enEst()) + ')' : ''}`;
        $('fAcct').textContent = acct8(accounts().find(a => a.id === entryAcct())?.account) || '-';
    }
    async function loadEntryTarget(code, quiet = false) {
        const seq = ++enQuoteSeq; if (!quiet) $('enUntil').dataset.auto = '1';
        try {
            const q = await api('GET', `/entry-quote?code=${encodeURIComponent(code)}&acct=${encodeURIComponent(entryAcct())}${EN_MA[$('enCmp').value] ? '&cmp=' + $('enCmp').value : ''}`, undefined, 'spot');
            if (seq !== enQuoteSeq) return; enQuoteAt = Date.now(); enTarget = q;
            if (!quiet) $('enSearch').value = `${q.name} ${q.code}`;
            // 특정가격 기본값(2026-12-24 사용자 요청): 잔고 행 · 자동완성 · 진입 켜기로 다른 종목을 고르면 그 종목 현재가(체결 없으면 전일종가)로 채운다.
            // 같은 종목을 다시 고를 때는 사용자가 고친 값을 그대로 둔다. 조용한 다시 읽기(10초 갱신 · 계좌 변경 · 감시 건 복원)는 바꾸지 않는다
            if (!quiet && (q.code !== enPriceCode || !enPrice) && (q.price || q.prev)) { enPrice = q.price || q.prev; enPriceCode = q.code; if ($('enCmp').value === 'price') $('enVal').value = fmt(enPrice); }
        } catch (error) { if (!quiet) { enTarget = null; say(error.message); } }
        updateForm();
    }
    function setEntryMode(on) {
        $('enOn').checked = on;
        if (on) {
            $('enBox').classList.remove('fold'); $('enFold').textContent = '▴'; $('enFold').setAttribute('aria-expanded', 'true'); saveEnFold(false);
            const lot = state?.lots.find(l => l.key === selectedLot && l.side === 'spot' && (l.kind === 'cash' || l.kind === 'loan')), sw = state?.watches.find(x => x.id === selectedWatch && !x.entry && x.side === 'spot');
            const code = lot?.code || sw?.code || '', kind = lot?.kind || sw?.kind;
            if (code && enTarget?.code !== code) { enTarget = null; if (kind === 'cash' || kind === 'loan') { const r = document.querySelector(`input[name="enCredit"][value="${kind === 'loan' ? 'credit' : 'cash'}"]`); if (r) r.checked = true; } loadEntryTarget(code); }
            if (!selectedWatch) { const r = document.querySelector('input[name="stopMode"][value="pct"]'); if (r) r.checked = true; }
            $('formMode').textContent = '새 진입 조건';
        } else if (!selectedWatch) $('formMode').textContent = selectedLot ? '새 조건' : '잔고에서 행을 고르세요';
        updateForm();
    }
    const saveEnFold = folded => { try { localStorage.setItem('short-stoploss-entry-fold', folded ? '1' : '0'); } catch {} };
    $('enOn').addEventListener('change', () => setEntryMode($('enOn').checked));
    $('enFold').addEventListener('click', () => { const f = $('enBox').classList.toggle('fold'); $('enFold').textContent = f ? '▾' : '▴'; $('enFold').setAttribute('aria-expanded', String(!f)); saveEnFold(f); updateForm(); });
    try { if (localStorage.getItem('short-stoploss-entry-fold') === '0') { $('enBox').classList.remove('fold'); $('enFold').textContent = '▴'; $('enFold').setAttribute('aria-expanded', 'true'); } } catch {}
    // 값 칸: 전일종가 대비는 %(0.5%p씩), 특정가격 대비는 원(호가 단위로). 칸 너비는 두 모드가 같다
    function setEnMode(m) {
        if (m === 'price' && !enPrice && enTarget && (enTarget.price || enTarget.prev)) { enPrice = enTarget.price || enTarget.prev; enPriceCode = enTarget.code; } // 특정가격으로 바꿨는데 값이 없으면 현재가로 시작
        $('enCmp').value = m; $('enVal').value = m === 'prev' ? enPct : m === 'price' && enPrice ? fmt(enPrice) : ''; $('enUnit').textContent = m === 'price' ? '원' : '%';
        // 이평 기준은 값 칸이 없다(자리는 남겨 줄이 흔들리지 않게 한다)
        for (const n of [$('enVal'), $('enUp').parentNode, $('enUnit')]) n.style.visibility = EN_MA[m] ? 'hidden' : '';
        if (EN_MA[m] && enTarget && enTarget.maCmp !== m) loadEntryTarget(enTarget.code, true);
        updateForm();
    }
    function stepEn(d) {
        if (EN_MA[$('enCmp').value]) return;
        if ($('enCmp').value === 'prev') { const v = Math.round(((parseFloat(enPct) || 0) + d * 0.5) * 10) / 10; enPct = (v >= 0 ? '+' : '') + v.toFixed(1); $('enVal').value = enPct; }
        else { const v = num($('enVal').value) || enPrice || enPrev() || enTarget?.price || 0; if (!v) return; enPrice = d > 0 ? tickUp(v, enTarget?.etf) : tickDown(v, enTarget?.etf); $('enVal').value = fmt(enPrice); }
        updateForm();
    }
    $('enCmp').addEventListener('change', () => setEnMode($('enCmp').value));
    $('enUp').addEventListener('click', () => stepEn(1)); $('enDown').addEventListener('click', () => stepEn(-1));
    $('enVal').addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepEn(e.key === 'ArrowUp' ? 1 : -1); } });
    $('enVal').addEventListener('input', () => { if ($('enCmp').value === 'price') enPrice = num($('enVal').value); else { const v = parseFloat($('enVal').value); if (Number.isFinite(v)) enPct = (v >= 0 ? '+' : '') + v.toFixed(1); } updateForm(); });
    $('enVal').addEventListener('blur', () => { $('enVal').value = $('enCmp').value === 'price' ? (enPrice ? fmt(enPrice) : '') : enPct; });
    $('enAcct').addEventListener('change', () => { $('enAcct').dataset.touched = '1'; if (enTarget) loadEntryTarget(enTarget.code, true); updateForm(); });
    for (const r of document.querySelectorAll('input[name="enCredit"]')) r.addEventListener('change', updateForm);
    $('enUntil').addEventListener('input', () => { $('enUntil').dataset.auto = '0'; });
    for (const id of ['enBase', 'enOp', 'enTicks', 'enUpper', 'enAmt', 'enShares', 'enUntil']) { $(id).addEventListener('input', updateForm); $(id).addEventListener('change', updateForm); }
    for (const r of document.querySelectorAll('input[name="enQtyMode"]')) r.addEventListener('change', updateForm);
    $('enAmt').addEventListener('blur', () => { const n = num($('enAmt').value); if (n) $('enAmt').value = fmt(n); });
    // 종목명 자동완성(서버 종목 목록): 두 글자 이상(또는 숫자 코드)에 후보를 최대 8개, 위아래 화살표 · Enter · 마우스로 고른다
    const enList = el('div', { class: 'ac-list', id: 'enList', role: 'listbox', hidden: true }); document.body.append(enList);
    let enSearchTimer = 0, enHits = [], enHl = -1, enSearchSeq = 0;
    function renderEnList() {
        enList.textContent = '';
        enHits.forEach((h, i) => enList.append(el('div', { class: i === enHl ? 'hl' : '', role: 'option', onmousedown: e => { e.preventDefault(); pickEnStock(h); } }, el('b', {}, h.name), el('span', { class: 'muted' }, h.code), el('em', {}, h.market || ''))));
        enList.hidden = !enHits.length;
        if (enHits.length) { const r = $('enSearch').getBoundingClientRect(); enList.style.left = Math.round(r.left) + 'px'; enList.style.top = Math.round(r.bottom + 2) + 'px'; enList.style.width = Math.round(Math.max(r.width, 240)) + 'px'; }
    }
    function pickEnStock(h) { clearTimeout(enSearchTimer); enSearchSeq++; enHits = []; enHl = -1; renderEnList(); selectedLot = ''; selectedWatch = ''; $('enSearch').value = `${h.name} ${h.code}`; renderAll(); loadEntryTarget(h.code); }
    $('enSearch').addEventListener('input', () => {
        if (enEnterPending) return;
        clearTimeout(enSearchTimer); const q = $('enSearch').value.trim();
        if (q.length < 2 && !/^\d{3,}$/.test(q)) { enHits = []; renderEnList(); return; }
        const seq = ++enSearchSeq;
        enSearchTimer = setTimeout(async () => { try { const d = await api('GET', `/stock-search?q=${encodeURIComponent(q)}`, undefined, 'spot'); if (seq !== enSearchSeq) return; enHits = d.stocks || []; enHl = enHits.length ? 0 : -1; renderEnList(); } catch { enHits = []; renderEnList(); } }, 150);
    });
    // 한글 조합 중 Enter는 조합 확정 뒤 input이 한 번 더 와서 목록을 다시 띄우므로, 조합이 끝난 다음에 고른다
    let enEnterPending = false;
    $('enSearch').addEventListener('compositionend', () => { if (!enEnterPending) return; enEnterPending = false; setTimeout(() => { clearTimeout(enSearchTimer); enSearchSeq++; if (enHits[enHl]) pickEnStock(enHits[enHl]); else { enHits = []; renderEnList(); } }, 0); });
    $('enSearch').addEventListener('keydown', e => {
        if (!enHits.length) return;
        if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) { enEnterPending = true; setTimeout(() => { enEnterPending = false; }, 400); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); enHl = (enHl + (e.key === 'ArrowDown' ? 1 : -1) + enHits.length) % enHits.length; renderEnList(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (enHits[enHl]) pickEnStock(enHits[enHl]); }
        else if (e.key === 'Escape') { enHits = []; renderEnList(); }
    });
    $('enSearch').addEventListener('focus', () => { try { $('enSearch').select(); } catch {} }); // 고른 종목 글자를 바로 덮어써 다른 종목을 찾을 수 있게
    $('enSearch').addEventListener('blur', () => setTimeout(() => { enHits = []; renderEnList(); }, 120));
    window.__ssEntry = () => ({ active: entryActive(), target: enTarget, value: entryValue(), warn: entryWarn(), thr: enThr() }); // 화면 시험용
    async function addEntry() {
        const v = formValue(), ev = entryValue(), w = entryWarn(); if (w) return;
        if (!v.stopOn && !v.profitOn && !confirm('청산 조건(손절 · 익절)이 없습니다. 진입만 하고 청산은 감시하지 않습니다. 계속할까요?')) return;
        const thr = enThr(), p = enTarget.price;
        if (ev.entryBase === 'price' && p && entryHitC(ev.entryOp, p, thr) && !confirm(`지금 현재가 ${fmt(p)}이 이미 조건(${EN_OPS[ev.entryOp][0]} ${fmt(thr)})을 만족합니다. 등록하면 바로 매수 주문이 나갈 수 있습니다. 계속할까요?`)) return;
        act(async () => { const r = await api('POST', '/watches', { ...v, ...ev, until: v.until }, 'spot'); selectedWatch = r.id; if (r.untilNote) say(r.untilNote); });
    }
    const entryHitC = (op, price, thr) => op === 'le' ? price <= thr : op === 'lt' ? price < thr : op === 'ge' ? price >= thr : price > thr;

    // ---- 갱신 ----
    function fillTitles(table) { for (const td of table.tBodies[0].querySelectorAll('td')) if (!td.title && !td.querySelector('input,button')) td.title = td.textContent.replace(/s+/g, ' ').trim(); }
    function renderAll() { if (!state) return; renderTop(); renderLots(); renderWatches(); markDashes($('lotsTable')); markDashes($('watchTable')); fillTitles($('lotsTable')); fillTitles($('watchTable')); }
    async function act(fn) { busy = true; updateForm(); try { await fn(); await poll(); } catch (error) { say(error.message); await poll().catch(() => {}); } finally { busy = false; updateForm(); } }
    // 현물 · 대주는 서버가 따로라 둘을 함께 읽어 한 목록으로 합친다(2026-12-05). 행 키 · 감시 건의 잔고 키에는 방향을 붙여 겹치지 않게 하고(rawKey · rawLotKey는 서버 값),
    // 서버로 보내는 요청은 행의 방향(side)에 맞는 주소로 보낸다.
    function mergeStates(st) {
        const other = SIDES.map(s => st[s]).filter(Boolean), base = [st.short, st.spot].find(x => x && !x.failed) || st.short;
        const spotAcct = id => st.spot?.accounts?.find(a => a.id === id);
        return { ...base,
            lots: SIDES.flatMap(s => (st[s]?.lots || []).map(l => ({ ...l, side: s, rawKey: l.key, key: s + '|' + l.key }))),
            watches: SIDES.flatMap(s => (st[s]?.watches || []).map(w => ({ ...w, side: s, rawLotKey: w.lotKey, lotKey: s + '|' + w.lotKey }))),
            accounts: (base.accounts || []).map(a => ({ ...a, uncl: spotAcct(a.id)?.uncl, unclD1: spotAcct(a.id)?.unclD1, unclD2: spotAcct(a.id)?.unclD2 })),
            enabled: other.some(x => x.enabled), halted: other.some(x => x.halted),
            lotsError: other.map(x => x.lotsError).filter(Boolean).join(' / '), lotsAt: Math.max(0, ...other.map(x => x.lotsAt || 0)) || base.lotsAt };
    }
    async function poll() {
        // 한쪽만 실패해도 다른 쪽은 보여 준다(실패한 쪽은 비워 두고 잔고 조회 문구에 이유를 적음). 둘 다 실패하면 오류
        const res = await Promise.allSettled(SIDES.map(s => api('GET', '/state', undefined, s)));
        if (res.every(r => r.status === 'rejected')) throw res[0].reason;
        states = Object.fromEntries(SIDES.map((s, i) => [s, res[i].status === 'fulfilled' ? res[i].value : { failed: true, lots: [], watches: [], accounts: [], enabled: false, halted: false, lotsError: `${s === 'spot' ? '현물' : '대주'} 조회 실패: ${res[i].reason?.message || ''}` }]));
        const s = mergeStates(states), ok = states.short.failed ? states.spot : states.short;
        offset = ok.now - Date.now(); state = s;
        if (selectedWatch && !s.watches.some(w => w.id === selectedWatch)) selectedWatch = '';
        renderAll(); updateForm();
        if (selectedLot && !entryActive()) fillLotInfo(currentLot());
        autoUntil(); autoTrigger(); refreshTrail();
        if (entryActive() && enTarget && Date.now() - enQuoteAt > 10000) loadEntryTarget(enTarget.code, true);
        followScale();
    }
    // 독립창 앱: '메인창과 보기배율 동기화'를 켰을 때만 메인 화면의 확대 · 축소 배율을 따라간다(2026-11-26, 기본 끔, 이 창에 저장). 메인 화면이 바꾼 배율을 5초마다 확인한다
    let scaleAt = 0;
    async function followScale() {
        if (!native || !token || !$('scaleSync')?.checked || Date.now() - scaleAt < 5000) return; scaleAt = Date.now();
        try {
            const r = await fetch('/api/short-stoploss/window-info', { headers: auth() }); if (!r.ok) return;
            const ratio = Number((await r.json()).scale) / devicePixelRatio;
            if (Number.isFinite(ratio) && ratio >= 0.25 && ratio <= 4 && Math.abs(ratio - 1) > 0.02) native.postMessage('page-scale:' + ratio);
        } catch {}
    }
    setInterval(() => { $('clock').textContent = new Date(serverNow() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' '); }, 500);
    let timer;
    // 창 크기 맞추기(2026-11-28 사용자 요청: 설정란에 스크롤이 생기지 않게): 독립창 앱에서 열 때 한 번, 설정란이 넘치는 만큼 창 높이를,
    // 폭이 WINDOW_WIDTH보다 좁으면 그만큼 폭을 늘려 달라고 앱에 알린다. 줄이지는 않고, 설정란을 접어 둔 상태에서는 건드리지 않는다
    // (앱은 화면 아래 끝을 넘으면 창을 위로 올리고, 화면보다 크면 화면 높이까지만 늘린다)
    const WINDOW_WIDTH = 1304; let sized = false; // 1220 → 1304(2026-12-02 사용자 요청: 잔고 공매도액 · 매입액, 감시 · 청산액 열 84px만큼 가로폭을 키움)
    function fitWindow() {
        if (sized || !native || document.body.classList.contains('form-closed')) return; sized = true;
        const f = $('formCard'), dh = Math.max(0, f.scrollHeight - f.clientHeight), dw = Math.max(0, WINDOW_WIDTH - window.innerWidth);
        if (dw || dh) native.postMessage(`resize-window:${Math.ceil(dw)},${Math.ceil(dh)},${window.innerWidth},${window.innerHeight}`);
    }
    async function loop() { clearTimeout(timer); try { await poll(); fitWindow(); } catch (error) { say(error.message); } timer = setTimeout(loop, document.hidden ? 10000 : 2000); }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });
    // 열 폭 조절: 머리글 오른쪽 경계를 끌면 그 열의 폭이 바뀐다. 폭은 이 PC 브라우저에 저장하고, 경계를 두 번 누르면 처음 폭으로 돌아간다.
    // 열 폭: 날짜 · 수량 · 체크 · 버튼 같은 열은 기본 폭 그대로(data-base), 종목 · 가격 · 문구 열(data-flex)만 남는 폭을 기본 폭 비율로 나눠 가진다.
    // 머리글 오른쪽 경계를 끌면 그 열 폭이 바뀌고(이 PC 브라우저에 저장), 경계를 두 번 누르면 처음 상태로 돌아간다.
    function resizable(table, key) {
        const cols = [...table.querySelectorAll('colgroup col')], ths = [...table.tHead.rows[0].cells], wrap = table.parentElement;
        const base = cols.map(c => Number(c.dataset.base) || 60), flex = cols.map(c => c.hasAttribute('data-flex'));
        let custom = false;
        const setWidths = ws => { ws.forEach((w, i) => { cols[i].style.width = w + 'px'; }); table.style.width = ws.reduce((a, b) => a + b, 0) + 'px'; };
        function autoFit() {
            if (custom) return;
            // 화면 배율(175% 등)에서는 clientWidth가 반올림돼 실제 폭보다 0.x px 클 수 있어 표 아래 가로 스크롤이 생긴다. 소수점 폭을 내림하고 1px 여유를 둔다
            const avail = Math.min(wrap.clientWidth, Math.floor(wrap.getBoundingClientRect().width)) - 1, sum = base.reduce((a, b) => a + b, 0), flexSum = base.reduce((a, b, i) => a + (flex[i] ? b : 0), 0);
            const extra = Math.max(0, avail - sum);
            const ws = base.map((b, i) => flex[i] ? Math.floor(b + extra * b / flexSum) : b);
            ws[flex.lastIndexOf(true)] += Math.max(0, avail - ws.reduce((a, b) => a + b, 0)); // 내림으로 남은 몇 px
            setWidths(ws);
        }
        try { const saved = JSON.parse(localStorage.getItem(key) || 'null'); if (Array.isArray(saved) && saved.length === cols.length && saved.every(w => w > 0)) { custom = true; setWidths(saved); } } catch {}
        const save = () => { try { localStorage.setItem(key, JSON.stringify(cols.map(c => parseFloat(c.style.width) || 0))); } catch {} };
        ths.forEach((th, i) => {
            const grip = el('span', { class: 'col-grip', 'aria-hidden': 'true', title: '끌어서 열 폭 조절 · 두 번 누르면 처음 폭' });
            grip.addEventListener('pointerdown', e => {
                e.preventDefault(); grip.setPointerCapture(e.pointerId);
                custom = true;
                const ws = cols.map(c => parseFloat(c.style.width) || 0), start = e.clientX, width = ws[i];
                const move = ev => { ws[i] = Math.max(32, Math.round(width + ev.clientX - start)); setWidths(ws); };
                const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); save(); };
                grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
            });
            grip.addEventListener('dblclick', () => { custom = false; try { localStorage.removeItem(key); } catch {} autoFit(); });
            th.append(grip);
        });
        new ResizeObserver(autoFit).observe(wrap); autoFit();
    }
    // 설정란 방향 바꾸기(2026-12-05): 고른 행의 방향을 따른다. 마지막으로 고른 방향은 이 PC에 저장
    function applySide() {
        document.body.classList.toggle('side-spot', SPOT());
        // 짧은 방향 문구(부등호 · 상한가로/하한가로 등)는 한 요소의 글자를 바꾼다. 긴 설명(풍선)은 sd-short · sd-spot 중 하나만 보인다
        for (const n of document.querySelectorAll('[data-spot]')) n.textContent = SPOT() ? n.dataset.spot : n.dataset.short;
        signLabels();
    }
    function setSide(next) {
        if (next === side) return;
        side = next; try { localStorage.setItem('order-tab', side); } catch {}
        if (next === 'short') { $('enOn').checked = false; enTarget = null; }
        trailView = null; applySide();
    }
    // 표에 보일 방향(전체 · 현물 · 대주): 고른 행이 가려지면 설정란을 비운다
    function clearSelection() {
        selectedLot = ''; selectedWatch = ''; trailView = null; triggerAuto = false; $('enOn').checked = false; enTarget = null; $('enSearch').value = '';
        fillLotInfo(null); $('trigger').value = ''; $('trigger').placeholder = ''; $('targetPrice').value = '';
        setExit({ stopOn: true, stopMode: 'price', stopPct: 3, stopBasis: 'avg', profitOn: false, targetOn: true, targetMode: 'pct', targetPct: 3, targetBasis: 'avg', target: 0, trailOn: false, trailMin: 15, trailMa: 10 });
        $('formMode').textContent = '잔고에서 행을 고르세요';
    }
    function setFilter(next) {
        if (next === filter) return;
        filter = next; try { localStorage.setItem('order-filter', filter); } catch {}
        if (filter !== 'all') setSide(filter); // 현물 · 대주만 보면 설정란도 그 방향
        const cur = currentLot(); if (cur && filter !== 'all' && cur.side !== filter) clearSelection();
        for (const b of document.querySelectorAll('.ss-filter button')) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
        $('unclTags').dataset.sig = '\u0000'; // 현금미수금 꼬리표를 다시 그리게
        if (state) { renderAll(); updateForm(); }
    }
    for (const b of document.querySelectorAll('.ss-filter button')) { b.setAttribute('aria-pressed', String(b.dataset.filter === filter)); b.addEventListener('click', () => setFilter(b.dataset.filter)); }
    applySide(); setExit({ stopOn: true, stopMode: 'price', stopPct: 3, stopBasis: 'avg', profitOn: false, targetOn: true, targetMode: 'pct', targetPct: 3, targetBasis: 'avg', target: 0, trailOn: false, trailMin: 15, trailMa: 10 });
    window.__ssSide = () => side; // 화면 시험용(설정란 방향)
    window.__ssFilter = () => filter;
    // 잔고 · 감시 목록 높이 나누기(2026-12-05 사용자 요청): 두 칸 사이 띠를 끌면 위 칸 비율이 바뀐다(이 PC에 저장, 두 번 누르면 반반, 키보드 ↑ ↓).
    // 두 칸의 flex-grow(basis 0) 비율로 나누므로 창 크기가 바뀌어도 비율이 유지되고, 각 칸은 머리글이 가려지지 않게 최소 높이를 지킨다
    (() => {
        const bar = $('split'), top = $('lotsCard'), bottom = $('watchCard'), box = bar.parentElement, MIN = 90;
        let ratio = 0.5; try { const v = Number(localStorage.getItem('short-stoploss-split')); if (v > 0 && v < 1) ratio = v; } catch {}
        const apply = () => { top.style.flex = `${ratio} 1 0`; bottom.style.flex = `${1 - ratio} 1 0`; bar.setAttribute('aria-valuenow', String(Math.round(ratio * 100))); };
        const clamp = r => { const h = box.getBoundingClientRect().height - bar.offsetHeight, lo = h > MIN * 2 ? MIN / h : 0.1; return Math.min(1 - lo, Math.max(lo, r)); };
        const save = () => { try { if (Math.abs(ratio - 0.5) < 0.001) localStorage.removeItem('short-stoploss-split'); else localStorage.setItem('short-stoploss-split', String(ratio)); } catch {} };
        bar.addEventListener('pointerdown', e => {
            e.preventDefault(); bar.setPointerCapture(e.pointerId); bar.classList.add('drag'); document.body.classList.add('split-drag');
            const move = ev => { const r = box.getBoundingClientRect(), h = r.height - bar.offsetHeight; if (h <= 0) return; ratio = clamp((ev.clientY - r.top - bar.offsetHeight / 2) / h); apply(); };
            const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); bar.classList.remove('drag'); document.body.classList.remove('split-drag'); save(); };
            bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
        });
        bar.addEventListener('dblclick', () => { ratio = 0.5; apply(); save(); });
        bar.addEventListener('keydown', e => { if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault(); ratio = clamp(ratio + (e.key === 'ArrowUp' ? -0.03 : 0.03)); apply(); save(); });
        bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); ratio = clamp(ratio); if (ratio !== 0.5) apply();
    })();
    sortable($('lotsTable'), 'lots'); sortable($('watchTable'), 'watch'); // 정렬 단추를 먼저 넣고 열 폭 손잡이는 그 뒤에
    resizable($('lotsTable'), 'short-stoploss-cols-lots-v3'); resizable($('watchTable'), 'short-stoploss-cols-watch-v4'); // 열 순서가 바뀌어(2026-11-24) · 감시가 열이 청산 조건 열로 넓어져(2026-11-28) · 금액 열이 생겨(2026-12-02) 예전에 저장한 폭은 쓰지 않는다
    autoUntil(); loadCalendar(); loop();
})();
