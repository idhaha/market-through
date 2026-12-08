(() => {
    'use strict';
    const editStorageKey = 'rankChartGuideEditsV1', maxText = 20000, entries = new Map();
    function validEdits(value) {
        const result = Object.create(null);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
        for (const [key, text] of Object.entries(value).slice(0, 64)) {
            if (/^[A-Za-z][A-Za-z0-9:_-]{0,199}$/.test(key) && typeof text === 'string' && text.length <= maxText && text.trim()) result[key] = text;
        }
        return result;
    }
    let edits = Object.create(null), editor;
    try { edits = validEdits(JSON.parse(localStorage.getItem(editStorageKey))); } catch {}
    function plainText(element) {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
        copy.querySelectorAll('td,th').forEach(node => node.append('\t'));
        copy.querySelectorAll('h1,h2,h3,h4,h5,p,dt,dd,li,tr,div').forEach(node => node.append('\n'));
        return copy.textContent.replace(/\n{3,}/g, '\n\n').trim();
    }
    function renderEdit(entry) {
        const text = edits[entry.key];
        if (typeof text === 'string') {
            const p = document.createElement('p'); p.className = 'chart-guide-custom-text'; p.textContent = text;
            entry.target.replaceChildren(p);
        } else entry.target.replaceChildren(...entry.original.map(node => node.cloneNode(true)));
    }
    function applyEdits(value) {
        edits = validEdits(value);
        try { localStorage.setItem(editStorageKey, JSON.stringify(edits)); } catch {}
        entries.forEach(renderEdit);
    }
    function createEditor() {
        const dialog = document.createElement('dialog'); dialog.className = 'chart-guide-editor';
        dialog.setAttribute('aria-labelledby', 'chartGuideEditorTitle');
        dialog.innerHTML = '<form><h2 id="chartGuideEditorTitle">설명 편집</h2><p class="chart-guide-editor-context"></p><label for="chartGuideEditorText">설명 내용</label><textarea id="chartGuideEditorText" maxlength="20000" spellcheck="false" required></textarea><p class="chart-guide-editor-hint">현재 선택한 탭의 설명만 수정합니다. 내용은 일반 텍스트로 저장됩니다.</p><p role="status"></p><div class="chart-guide-editor-actions"><button type="button" data-reset>기본 설명 불러오기</button><span></span><button type="button" data-cancel>취소</button><button type="submit">저장</button></div></form>';
        document.body.append(dialog);
        const input = dialog.querySelector('textarea'), status = dialog.querySelector('[role=status]');
        let active;
        function restoreFocus() { const button = active?.button, onClose = active?.onClose; active = null; button?.focus(); onClose?.(); }
        function close() { dialog.close(); restoreFocus(); }
        dialog.querySelector('[data-reset]').addEventListener('click', () => { input.value = active.entry.defaultText; status.textContent = '저장을 누르면 기본 설명으로 복원됩니다.'; input.focus(); });
        dialog.querySelector('[data-cancel]').addEventListener('click', close);
        dialog.addEventListener('close', () => { if (!dialog.open) restoreFocus(); });
        dialog.querySelector('form').addEventListener('submit', event => {
            event.preventDefault();
            const text = input.value.trim();
            if (!text) { status.textContent = '설명 내용을 입력하세요.'; input.focus(); return; }
            if (text.length > maxText) { status.textContent = '설명은 20,000자까지 저장할 수 있습니다.'; input.focus(); return; }
            const next = { ...edits };
            if (text === active.entry.defaultText.trim()) delete next[active.entry.key]; else next[active.entry.key] = text;
            try { localStorage.setItem(editStorageKey, JSON.stringify(next)); }
            catch { status.textContent = '설명을 저장하지 못했습니다. 브라우저 저장 공간을 확인해 주세요.'; return; }
            edits = validEdits(next); renderEdit(active.entry);
            if (typeof saveAppData === 'function') {
                try { Promise.resolve(saveAppData()).catch(() => {}); } catch {}
            }
            close();
        });
        return { open(entry, button, onClose) {
            if (dialog.open) return;
            active = { entry, button, onClose }; dialog.querySelector('.chart-guide-editor-context').textContent = entry.label;
            input.value = edits[entry.key] ?? entry.defaultText; status.textContent = '';
            dialog.showModal(); input.focus(); input.setSelectionRange(0, 0);
        } };
    }
    function makeEditable(button, guide, beforeOpen = () => {}) {
        if (button.dataset.guideEditable) return;
        button.dataset.guideEditable = 'true'; button.title = '마우스 오버: 설명 보기 · 더블클릭 또는 F2: 설명 편집'; button.setAttribute('aria-keyshortcuts', 'F2');
        const targets = [...guide.querySelectorAll('[role=tabpanel]')];
        let doubleClickTarget;
        button.addEventListener('mousedown', event => {
            if (event.detail === 1) doubleClickTarget = guide.classList.contains('is-visible') ? targets.find(node => !node.hidden) || guide : null;
        });
        for (const target of targets.length ? targets : [guide]) {
            const key = target.id || `${guide.id}Content`;
            const label = document.getElementById(target.getAttribute('aria-labelledby'))?.textContent;
            const entry = { key, target, original: [...target.childNodes].map(node => node.cloneNode(true)), defaultText: plainText(target),
                label: `${button.closest('.panel')?.querySelector('h2')?.textContent || '차트'}${label ? ' · ' + label : ''}` };
            entries.set(key, entry); if (Object.hasOwn(edits, key)) renderEdit(entry);
        }
        function open(event) {
            event.preventDefault(); event.stopPropagation();
            const target = event.type === 'dblclick' && doubleClickTarget || targets.find(node => !node.hidden) || guide, key = target.id || `${guide.id}Content`;
            doubleClickTarget = null;
            const reopen = () => {
                beforeOpen();
                if (target !== guide && target.hidden) [...guide.querySelectorAll('[role=tab]')].find(tab => tab.getAttribute('aria-controls') === target.id)?.click();
            };
            reopen();
            if (!editor) editor = createEditor();
            editor.open(entries.get(key), button, reopen);
        }
        button.addEventListener('dblclick', open);
        button.addEventListener('keydown', event => { if (event.key === 'F2') open(event); });
    }
    const people = ['개인', '외국인', '기관'];
    const rows = (labels, transport, source) => labels.map(label => ({ label, transport, source }));
    function description(kind, broker, mode) {
        const minute = mode === 'minute';
        if (kind === 'concentration' && broker === 'ls') return {
            sources:[...rows(['종목 거래대금'],'REST API',minute?'LS t8452 · 종목 1분봉':'LS t8451'),...rows(['시장 거래대금'],'REST API',minute?'LS t8409 · 업종 1분봉':'LS t8429')],
            unit:'쏠림율 = 선택 종목 거래대금 ÷ 소속 시장 거래대금 ×100. 단위는 %이며 순매수 비율이 아닙니다.',
            note:minute?'화면을 갱신할 때 서버가 LS REST로 종목(t8452)·업종(t8409)의 분별 거래대금을 조회합니다. 실시간 수신값은 쓰지 않으며 조회 결과는 서버 메모리에만 잠시 보관합니다. 어느 한쪽이 없는 분은 비율을 만들지 않습니다.':'종목·업종의 일별 보고 거래대금을 사용합니다.',
            candles:'키움증권 · 선택 종목의 일봉 ka10081, 분봉 ka10080을 공유합니다. LS 카드도 가격 캔들은 키움입니다.',
            extra:'종목은 LS 통합시장, 시장은 LS 업종지수 기준입니다. 업종의 KRX+NXT 통합 범위는 미확인으로 두며, 분모가 없거나 0인 구간은 비율을 만들지 않습니다.',
            comparison:'키움 분봉은 추정 거래대금, 한투·LS는 보고 거래대금을 사용하므로 집계 범위·시각과 계산 방식 차이를 확인하세요.' };
        if (kind === 'turnover' && broker !== 'kiwoom') return {
            sources:rows(['KOSPI','KOSDAQ'],minute&&broker!=='ls'?'웹소켓 우선 · REST 보완':'REST API',broker==='ls'?(minute?'LS t8409 · 업종 1분봉':'LS t8429'):(minute?'한투 H0UPCNT0 · FHKUP03500200':'한투 FHKUP03500100')),
            unit:minute?(broker==='ls'?'표시 단위는 조원이며, 각 분까지 더한 당일 누적 거래대금입니다. 순매수대금이 아닙니다.':'표시 단위는 조원이며, 각 분에 관측한 당일 누적 거래대금입니다. 순매수대금이 아닙니다.'):'표시 단위는 조원이며, 각 거래일의 보고 거래대금입니다.',
            note:minute&&broker==='ls'?'화면을 갱신할 때 서버가 LS REST 업종 1분봉(t8409)의 분별 거래대금을 조회해 그날 처음부터 더합니다. 실시간 수신값은 쓰지 않습니다. 장 시작 분부터 받지 못한 날은 누적값을 만들지 않습니다.':minute?'웹소켓 누적값을 분당 마지막 값으로 저장하고 완료된 분부터 표시합니다. 과거·미수신 구간은 같은 증권사의 REST 자료로 보완하며, 복원할 수 없는 값은 결측으로 남깁니다.':'같은 증권사의 시장 일별 거래대금을 사용합니다. 키움 거래대금으로 빈 값을 대체하지 않습니다.',
            candles:'키움증권 · 선택 시장 현물지수 일봉 ka20006, 분봉 ka20005를 공유합니다.',
            extra:(minute?'주황색 5일평균 기준선은 선택 시장에서 화면의 거래일을 뺀 직전 5거래일의 일봉 거래대금(키움) 평균입니다. 마우스를 올리면 그 시각까지의 당일 누적이 5일 평균의 몇 %인지 함께 표시합니다. 하루 전체 금액의 평균이며 같은 시각의 평균은 아닙니다. 직전 거래일이 5일보다 적으면 표시하지 않습니다. ':'')+'시장 업종지수의 거래대금입니다. KRX+NXT 통합 집계 여부는 별도 확인이 필요합니다.',
            comparison:'기존 키움 분봉 거래대금은 지수×거래량 기반 추정치이므로, 보고 거래대금을 쓰는 한투·LS와 다를 수 있습니다.' };
        if (kind === 'concentration') {
            const kis = broker === 'kis';
            return { sources: kis
                ? [...rows(['종목 거래대금'], 'REST API', minute ? '한투 FHKST03010230 · 통합 종목' : '한투 FHKST03010100 · 통합 종목'), ...rows(['시장 거래대금'], 'REST API', minute ? '한투 FHKUP03500200 · 업종지수' : '한투 FHKUP03500100 · 업종지수')]
                : [...rows(['종목 거래대금'], 'REST API', minute ? '키움 ka10080 · 통합 종목(_AL)' : '키움 ka10081 · 통합 종목(_AL)'), ...rows(['시장 거래대금'], 'REST API', minute ? '키움 ka20005 · 업종지수' : '키움 ka20006 · 업종지수')],
                unit: '쏠림율 = 선택 종목 거래대금 ÷ 해당 종목이 속한 시장의 거래대금 × 100. 표시 단위는 %입니다. 개인·기관·외국인 수급이나 순매수 비율이 아닙니다.',
                note: kis
                    ? minute ? '종목과 시장의 누적 거래대금을 각각 직전 1분 값과 차감해 해당 1분의 금액을 구합니다. 종목은 원, 업종은 백만원이므로 단위를 원으로 맞춰 계산합니다. 시장 분봉은 서버에서 분당 수집하며 누락된 분에 차액을 임의로 나누지 않습니다.' : '종목·업종 API가 보고한 일별 거래대금을 같은 원 단위로 환산해 계산합니다. 거래대금은 한투 REST 자료입니다.'
                    : minute ? '키움 분봉의 종가 × 거래량을 종목 거래대금 추정치로 사용합니다. 시장은 지수값을 100으로 나누고 거래량을 10,000배 한 뒤 곱한 추정치입니다. 실제 체결별 거래대금을 합산한 값과 다를 수 있습니다.' : '키움 일봉의 보고 거래대금(trde_prica)을 사용합니다. 원본 백만원을 원으로 맞춰 계산하며, 종가 × 거래량으로 추정하지 않습니다.',
                candles: '키움증권 · 선택 종목의 가격 캔들입니다. 일봉 ka10081, 1분봉 ka10080, 통합 종목코드(_AL)를 사용합니다. 쏠림율(한투)도 가격 캔들은 키움 자료를 공유합니다.',
                extra: minute ? '당일 누적 비중이 아니라 해당 1분의 거래대금 비중입니다. 종목과 지수의 시간대·제공 범위가 달라 분모가 없거나 0이면 비율을 만들지 않습니다. 가격 캔들이 있어도 쏠림율 선은 결측일 수 있습니다.' : '선택 종목이 코스피 소속이면 코스피, 코스닥 소속이면 코스닥을 분모로 사용합니다. 큰 값은 거래 집중도를 뜻하며 매수 우위를 뜻하지 않습니다.',
                comparison: '키움 분봉은 가격·거래량 기반 추정, 한투 분봉은 보고 누적 거래대금의 차분이므로 두 카드가 항상 같은 값을 보이지는 않습니다. 원천 갱신 시각과 시장 범위도 함께 확인하세요.' };
        }
        if (kind === 'turnover') return {
            sources: rows(['KOSPI', 'KOSDAQ'], 'REST API', minute ? '키움 ka20005 · 시장 지수 1분봉' : '키움 ka20006 · 시장 지수 일봉'),
            unit: minute ? '표시 단위는 조원입니다. 시장의 당일 누적 거래대금 추정치이며 순매수대금이나 거래 수량이 아닙니다.' : '표시 단위는 조원입니다. 각 거래일의 전체 거래대금이며 순매수대금이 아닙니다.',
            note: minute ? '시장 지수 종가(원본 ÷100) × 해당 분 거래량(원본 ×10,000)으로 분별 금액을 추정한 뒤 그날의 값들을 누적합니다. 실제 보고 거래대금과 다를 수 있으며 웹소켓 수신값이 아닙니다.' : '키움 일봉이 보고한 거래대금(trde_prica, 백만원)을 원으로 환산해 사용합니다. 종가 × 거래량 추정값이 아닙니다.',
            candles: '키움증권 · 선택한 코스피/코스닥 현물지수입니다. 일봉 ka20006, 분봉 ka20005로, 거래대금 계산에 쓰는 지수 가격과 같은 원천입니다.',
            extra: minute ? '주황색 5일평균 기준선은 선택 시장에서 화면의 거래일을 뺀 직전 5거래일의 일봉 거래대금(키움) 평균입니다. 마우스를 올리면 그 시각까지의 당일 누적이 5일 평균의 몇 %인지 함께 표시합니다. 하루 전체 금액의 평균이며 같은 시각의 평균은 아닙니다. 직전 거래일이 5일보다 적으면 표시하지 않습니다.' : '두 시장의 거래 규모를 비교합니다. 매수와 매도가 맞물린 전체 거래 금액이므로, 금액 증가만으로 순매수 증가를 판단할 수 없습니다.',
            comparison: '화면의 자동 새로고침 때 REST로 조회하며 서버 응답은 1분 캐시를 사용합니다. 작은 값이나 결측을 다른 시장의 값으로 대체하지 않습니다.' };
        if (kind === 'strength') return {
            sources: [...rows(['체결강도'], 'REST API', minute ? '키움 ka10046 · 체결강도추이 시간별(cntr_str)' : '키움 ka10047 · 체결강도추이 일별(cntr_str)'),
                ...(minute ? rows(['장중 등록 종목'], 'REST API', '키움 ka10095 · 관심종목정보(최대 100종목 한 번, 매분)') : [])],
            unit: '체결강도(%) = 매수 체결량 ÷ 매도 체결량 × 100. 100보다 크면 매수 체결이 많고(빨강), 작으면 매도 체결이 많습니다(파랑). 순매수 비율이나 거래대금이 아닙니다.',
            note: minute
                ? '당일 개장부터 그 분까지 쌓인 누적 체결강도를 키움이 계산한 값입니다. 통합(KRX+NXT) 08:00~20:00을 씁니다. 체결이 없는 분은 점을 만들지 않고 앞 점과 이어 그립니다. 키움은 가장 최근 거래일의 분 자료만 주므로, 장이 끝난 뒤 파일로 저장합니다. 등록 종목은 화면을 열지 않아도 장중에 매분 받고 밤에 하루치를 저장합니다. 그날 받은 값은 서버 파일에도 남겨 다른 종목을 보다가 돌아와도 바로 보입니다. 저장 이전 날짜는 만들 수 없습니다.'
                : '키움이 하루 단위로 주는 체결강도입니다. 한 번에 60거래일을 받고 더 불러오기로 이어 받습니다. 오늘 값은 장중에도 갱신 주기마다 바뀝니다.',
            candles: '키움증권 · 선택 종목의 일봉 ka10081, 분봉 ka10080을 쏠림율 카드와 같은 조회로 받습니다.',
            extra: '종목은 이 카드에서 직접 입력하거나 순위 테이블 · 종목수급 · 선물수급 · 쏠림율 카드에서 고릅니다. 분봉은 당일 누적값이라 장 초반에는 크게 흔들리고 장이 진행될수록 완만해집니다. 장 시작 전 NXT 거래가 없는 종목은 08:30 장전 시간외 체결만으로 500%처럼 큰 값이 나올 수 있습니다.',
            comparison: '2026-12-08부터 통합(_AL) 코드로 조회합니다. 그 전에 저장한 분봉은 KRX 정규장(09:00~15:30) 값이라 통합 값과 다릅니다(12/7 마감 뒤 삼성전자 KRX 97.90 · 통합 87.15). NXT 거래 대상이 아닌 종목의 통합 값은 KRX 값과 같습니다.' };
        if (kind === 'breadth') return {
            sources: minute
                ? [...rows(['ADR'], 'REST API', '키움 ka20001 · 업종(종합) 상승·하락 종목 수, 서버 1분 수집 + 직전 19거래일 확정값'), ...rows(['신고가 종목 수'], 'REST API', '키움 ka10016 · 신고가 목록 중 보통주'), ...rows(['신저가 종목 수'], 'REST API', '키움 ka10016 · 신저가 목록 중 보통주')]
                : [...rows(['ADR'], 'REST API', 'LS t1514 · 거래소 공식 상승·하락 종목 수 (KOSPI 2000~, KOSDAQ 2003~), 오늘은 키움 ka20001 장중 값'), ...rows(['신고가 · 신저가 종목 수'], '계산', '~2026-11-06: 키움 ka10081 종목별 일봉으로 계산'), ...rows(['신고가 · 신저가 종목 수'], 'REST API', '2026-11-09~: 키움 ka10016 마감 목록 중 보통주')],
            unit: 'ADR(왼쪽 축, %) = 최근 20거래일 상승 종목 수의 합 ÷ 하락 종목 수의 합 × 100입니다(상한가는 상승, 하한가는 하락에 포함, 보합은 빼고 셈). 100이면 상승과 하락이 균형, 120 이상은 과열권, 75 이하는 바닥권으로 봅니다. 왼쪽 축 범위는 지금 화면에 보이는 ADR 값의 최저 × 0.9(0 아래로는 내려가지 않음)부터 최고 × 1.1까지이며, 확대·축소·이동·더 불러오기를 하면 그 화면에 맞춰 다시 정합니다. ADR 100은 항상 신고가·신저가의 0선과 같은 높이에 두며, 100 위쪽과 아래쪽은 따로 늘이고 줄이므로 눈금 간격이 다를 수 있습니다. 80(바닥권)과 120(과열권)에는 검정 실선을 긋습니다. 신고가·신저가(오른쪽 축)는 종목 수(개)로, 선택 시장의 보통주 중 기준을 충족한 종목을 중복 제거해 센 값입니다. ETF · ETN · 리츠 · 인프라펀드 · 우선주 · 스팩은 세지 않습니다(종목 목록 키움 ka10099, 하루 1회). 신저가는 비교를 위해 아래쪽(음수 방향)에 그리지만 실제 종목 수는 양수입니다.',
            note: (minute
                ? 'ADR은 서버가 분마다 키움 업종현재가(ka20001)의 상승·상한·하락·하한 종목 수를 저장하고, 직전 19거래일의 확정 종목 수와 더해 계산합니다. 키움의 장중 값은 거래소 공식 집계와 몇 종목 다를 수 있으며, 그날 저녁 확정값으로 일봉 ADR을 다시 계산합니다. '
                : 'ADR은 거래소가 집계한 공식 상승·하락 종목 수(LS t1514)로 계산합니다. 그때 상장돼 있던 종목 기준이라 상장폐지 종목도 들어 있고, 범위는 거래소 기준(보통주·우선주·스팩·리츠 등 주식, ETF·ETN 제외)입니다. 날짜별 ADR 값은 서버 저장 파일(breadth/daily.json)에 함께 저장합니다. 매일 20:02 뒤 최근 40거래일을 다시 받아 확정하며, 오늘은 장중 키움 값(ka20001)으로 미리 보여 줍니다. 키움의 기준 날짜 조회가 실패해도 저장된 날짜로 ADR과 신고·신저를 그립니다(그때는 캔들 없음). LS가 종목 수를 0으로 주는 옛 날짜(KOSPI 2007-11까지, KOSDAQ 2004-05까지 일부)는 자료 없음으로 두고 그 날이 들어간 20일 구간은 ADR을 비웁니다. ')
                + '신고가·신저가는 키움의 250일 기간·고저가 기준·KRX+NXT 통합 조건으로 코스피와 코스닥 목록을 각각 조회하고 보통주만 셉니다. 머니마켓 · 채권 ETF는 거의 매일 신고가를 내고 인버스는 하락장에 신고가를 내므로 시장 방향을 흐려 뺍니다. 카드의 52주 표기는 250거래일 조건이며 정확히 365일을 세는 방식은 아닙니다. 웹소켓을 사용하지 않습니다.',
            candles: '키움증권 · 선택 시장의 코스피/코스닥 현물지수입니다. 일봉 ka20006, 분봉 ka20005를 사용합니다. KOSPI+KOSDAQ 합계 선택 시에도 캔들은 KOSPI입니다. 종목 수의 가격이 아니라 시장 지수 흐름을 함께 보는 캔들입니다.',
            extra: (minute
                ? '신고가·신저가: 공통 개장 확인 후 서버가 분당 한 번 목록을 조회해 그 시점의 종목 수를 저장합니다. 각 분에 새로 발생한 종목 수를 더한 값이 아니므로 감소할 수도 있습니다. 수집 이전의 분봉은 소급 생성하지 않습니다. 2026-11-06까지의 분봉 기록은 ETF · ETN이 섞인 기준이라 표시하지 않고 2026-11-09부터 보통주 기준으로 표시합니다. 장중 ADR은 이 기능을 반영한 날부터 분마다 저장하며, 그 전 날짜의 분봉에는 ADR이 없습니다.'
                : '신고가·신저가: 2026-11-06까지는 지금 상장된 보통주의 일봉(수정주가, KRX+NXT 통합)으로 날마다 직전 250거래일 고가(저가)를 넘은 종목을 세어 채웠습니다(KOSPI 1985-11~, KOSDAQ 1997-05~). 상장 뒤 250거래일이 안 된 종목은 세지 않고, 그 사이 상장폐지된 종목은 빠져 있어 먼 과거일수록 실제보다 적게 나옵니다. 2026-11-09부터는 장 마감 뒤 키움 목록의 보통주 수를 저장합니다.')
                + ' ADR을 일봉으로 직접 계산하지 않는 이유: 2026-09-14부터 거래소의 다음 날 기준가가 일봉 종가와 달라져, 일봉 종가끼리 비교하면 하루 수십 종목의 상승·하락이 반대로 잡혔습니다(9/14 이후 공식 대비 KOSPI 약 10, KOSDAQ 약 15포인트 낮게 계산됨). 그 전까지는 일봉 계산과 공식 집계가 평균 1포인트 안에서 맞았습니다.',
            comparison: 'ADR은 시장 전체의 상승·하락 폭을 보는 참고 지표로, 지수가 오르는데 ADR이 내려가면 일부 대형주만 오르는 장일 수 있습니다. 신고가가 많을수록 상승 참여 폭, 신저가가 많을수록 하락 압력이 넓다는 뜻입니다. ADR의 범위(우선주·스팩 포함)와 신고가·신저가의 범위(보통주만)는 다르며, 범위 차이에 따른 ADR 차이는 평균 1포인트 안팎입니다. 미수집은 실제 0과 구별합니다.' };
        if (kind === 'futures') {
            const sources = minute
                ? [...rows(['개인', '외국인', '기관'], 'REST API', 'LS t8463 · 30초 누적, 서버 1분 수집'), { label: '프로그램', transport: '미제공', source: '주식선물 종목별 프로그램 매매는 어느 증권사도 제공하지 않음 · 범례에 미제공으로 표시' }]
                : [...rows(['개인', '외국인', '기관'], 'REST API', 'LS t8462 · 일별'), { label: '프로그램', transport: '미제공', source: '주식선물 종목별 프로그램 매매는 어느 증권사도 제공하지 않음' }];
            return { sources, unit: '세 항목 모두 순매수 계약 수에 거래승수(주식 10주, ETF 100좌, LS t8402 승수를 반올림)를 곱한 주식 환산 수량입니다. 종목 수급과 같은 주·천주 단위로 표시하며, 절댓값 1,000주 이상은 천주로 표시하고 천주 미만 자릿수는 버립니다.',
                note: minute ? '서버가 등록 종목의 주식선물 투자자 수급을 장중(08:45~16:20) 1분마다 LS t8463으로 조회해 저장합니다. 30초 누적값 중 각 분의 마지막 값을 표시합니다. 값은 월물을 고를 수 없는 기초자산 단위로, 여러 월물을 합친 값입니다(2026-11-12 만기일에 만기 월물 거래가 15:20에 끝난 뒤에도 값이 15:45까지 바뀌어 확인). 그래서 만기일에도 끊기지 않고, 같은 투자자의 월물 교체 매매는 서로 지워져 보이지 않습니다. 장중 마지막 값(15:45)은 확정값이 아닙니다. 마감 뒤(16시대) 행에서 외국인·기관 값이 같은 크기로 반대로 정정되며, 이 행이 일별 확정값(t8462)과 같습니다. 과거 분봉은 저장을 시작한 날과 LS가 주는 전일분만 있습니다.'
                    : '각 거래일의 순매수 계약 수(LS t8462)에 거래승수를 곱한 값입니다. 마감 뒤 확정값과 같습니다. LS는 주식선물 일별 투자자 자료를 2026-02-11부터만 제공해 그 이전은 불러올 수 없습니다(일·주·월 단위 모두 같음). 프로그램 칸은 다른 수급 차트와 배치를 맞추려고 비워 둡니다.',
                candles: minute ? '한국투자증권 · 선물옵션 분봉(FHKIF03020200, 1분)입니다. 화면에 보일 때 그날의 최근월물(만기 지난 월물 포함)을 조회하며 저장하지 않습니다(서버 메모리 캐시, 장중 당일은 20초마다 갱신). 2025-10-29부터 받을 수 있고, 수급 기록이 없는 날도 캔들은 표시합니다. 최근월물은 매월 둘째 목요일 만기 다음 날부터 다음 월물입니다. 만기일에는 만기 월물 거래가 15:20에 끝나므로(마지막 봉 15:19) 15:20부터는 다음 월물 봉으로 이어 그립니다. 두 월물의 가격 차이만큼 15:20에 계단이 생길 수 있습니다.'
                    : 'LS · 연결선물 일봉(t8405, 최근월물만 연결)입니다. 만기마다 다음 최근월물로 이어 붙인 가격이라 월물 교체일에 가격이 끊겨 보일 수 있습니다.',
                extra: '주식선물 수급은 기초 종목 단위로 모든 월물을 합친 값으로 보입니다(월물별 조회 불가, 전체 월물 합 여부는 미확정). 주식선물이 없는 종목은 "주식선물이 없는 종목입니다"로 표시합니다.' };
        }
        if (kind === 'stock') {
            let sources, note;
            if (broker === 'kiwoom') {
                sources = [...rows(people, 'REST API', '키움 ka10060'), ...rows(['프로그램'], 'REST API', minute ? '키움 ka90008' : '키움 ka90013')];
                note = minute ? '개인·외국인·기관은 REST를 1분마다 조회한 당일 누적값입니다. 프로그램도 REST 조회이며 웹소켓을 사용하지 않습니다.' : '각 거래일의 순매수수량입니다. 투자자와 프로그램 모두 키움 REST 자료입니다.';
            } else if (broker === 'kis') {
                sources = minute
                    ? [{ label: '개인', transport: '미제공', source: '한투 장중 추정 API에 개인 항목 없음' }, ...rows(['외국인', '기관'], 'REST API', '한투 HHPTJ04160200 · 비정기 가집계'), ...rows(['프로그램'], '웹소켓', '한투 H0UNPGM0 · KRX+NXT 통합')]
                    : [...rows(people, 'REST API', '한투 FHPTJ04160001 · KRX · 날짜별 과거 조회'), ...rows(['프로그램'], 'REST API', '한투 FHPPG04650201 · KRX+NXT 통합')];
                note = minute ? '외국인·기관은 직원 가집계로 비정기 갱신됩니다. 1분마다 조회해도 같은 값이 반복될 수 있습니다. 프로그램은 계속 수신한 값 중 분당 마지막 누적값을 사용합니다.' : '투자자는 KRX, 프로그램은 통합시장 자료이므로 범위가 다릅니다. 당일 투자자 값은 장중 일봉에 넣지 않으며, 날짜를 지정해 과거 페이지를 추가 조회합니다.';
            } else {
                sources = [...rows(people, 'REST API', 'LS t1717 · KRX+NXT 통합 추정치'), ...rows(['프로그램'], 'REST API', 'LS t1637 · KRX+NXT 통합')];
                note = minute ? '투자자(t1717)와 프로그램(t1637) 모두 서버가 1분마다 REST로 조회해 저장합니다. 투자자는 추정치라 원천 갱신이 느리면 값이 반복됩니다. 프로그램은 분당 마지막 누적값을 사용합니다.' : '각 거래일의 순매수수량입니다. 개인·외국인·기관은 LS의 투자자 추정 자료입니다.';
            }
            return { sources, unit: '네 항목 모두 순매수수량입니다. 기본 단위는 주, 절댓값 1,000주 이상은 천주로 표시하며 천주 미만 자릿수는 버립니다. 매수대금이 아닙니다.', note,
                candles: '키움증권 · 선택 종목의 가격 캔들입니다. 일봉 ka10081, 분봉 ka10080을 사용하며 통합 종목코드(_AL)로 조회합니다. 한투·LS 카드의 캔들도 키움 자료입니다.',
                extra: minute ? '프로그램은 당일 누적값이며 분간 증감량이 아닙니다. 한투·LS 프로그램은 완료된 분부터 표시합니다. 투자자는 REST 관측 시각 기준이며, 장 마감 뒤에는 최종 관측값을 이어 표시할 수 있습니다.' : '같은 종목·같은 날짜라도 투자자 추정치, 거래소 범위와 집계 시점에 따라 증권사 간 값이 다를 수 있습니다.' };
        }
        // 시장 수급 / 시장 선물 수급 cards (rank-market-supply-chart.js 'test'): spot and index futures in one card.
        if (kind === 'marketTest') return {
            sources: minute
                ? [...rows(['현물 개인·외국인·기관'], 'REST API', '키움 ka10051 · KRX+NXT 통합, 서버 1분 수집'), ...rows(['현물 프로그램'], 'REST API', '키움 ka90005 · KRX+NXT 통합, 서버 1분 수집'),
                    ...rows(['선물 개인·외국인·기관 (주간)'], 'REST API', '한투 FHPTJ04030000 서버 1분 저장값을 먼저 쓰고, 빠진 분은 LS t8463(주간) 조회로 보완'),
                    ...rows(['선물 개인·외국인·기관 (야간)'], 'REST API', 'LS t8463(야간) · 서버 1분 수집'), { label: '선물 프로그램', transport: '미제공', source: '지수선물 프로그램 매매는 제공 원천 없음' }]
                : [...rows(['현물 개인·외국인·기관'], 'REST API', 'LS t1665 · KRX+NXT 통합'), ...rows(['현물 프로그램'], 'REST API', 'LS t1633 · KRX+NXT 통합'),
                    ...rows(['선물 개인·외국인·기관'], 'REST API', 'LS t8462 · 일별, 주간(D)만'), { label: '선물 프로그램', transport: '미제공', source: '지수선물 프로그램 매매는 제공 원천 없음' }],
            unit: '네 항목 모두 순매수대금이며 화면 단위는 억원입니다. 수량(주·계약)이 아닙니다. 선물 금액은 LS 원본에 100을 곱한 백만원 값으로, 기존 LS 일봉과 같은 배율입니다(HTS 대조 전).',
            note: minute
                ? '현물은 서버가 장중 1분마다 키움에서 받아 저장한 당일 누적값입니다. 선물은 주간 세션과 야간 세션(18:00~다음 날 06:00)을 이어 그리며, 야간은 서버가 LS t8463을 1분마다 받아 저장합니다. 분봉 과거는 저장된 날까지만 볼 수 있습니다.'
                : '각 거래일의 순매수대금입니다. 현물은 LS 일별 자료(t1665·t1633), 선물은 LS t8462 주간 일별 자료이며 야간 거래분은 더하지 않습니다.',
            candles: minute
                ? '현물: 키움 ka20005 코스피/코스닥 지수 분봉 · 선물: LS t8465(주간 분) · t8461(야간 분) KOSPI200/KOSDAQ150 선물 가격'
                : '현물: 키움 ka20006 코스피/코스닥 지수 일봉 · 선물: LS t2214(주간) · t8459(야간) 연결선물 일봉(최근월물만 연결)',
            extra: '시장 선택에서 KOSPI·KOSDAQ(현물) 또는 KOSPI200·KOSDAQ150 선물을 고릅니다. 선물을 고르면 제목이 시장 선물 수급으로 바뀝니다. 두 카드는 기본으로 KOSPI200 선물과 KOSDAQ150 선물을 보여 주고, 같은 카드 안의 다른 시장 값도 받아 Y축 범위를 맞춥니다.',
            comparison: minute ? '분봉은 각 분까지의 당일 누적 순매수대금이며 1분 동안의 증감이 아닙니다. 주간 선물은 한투 값과 LS 값이 섞일 수 있어 원천 시각과 집계 방식 차이로 경계에서 값이 튈 수 있습니다.' : '일봉 선물은 주간 세션만이라 야간 거래가 많은 날은 분봉의 야간 누적과 다르게 보일 수 있습니다.' };
        let sources, note;
        if (broker === 'kiwoom') {
            sources = [...rows(people, 'REST API', '키움 ka10051 · KRX+NXT 통합'), ...rows(['프로그램'], 'REST API', minute ? '키움 ka90005 · KRX+NXT 통합' : '키움 ka90010 · KRX+NXT 통합')];
            sources.push(...rows(['KOSPI선물·KOSDAQ선물 개인·외국인·기관'], 'REST API', minute?'주간: 한투 FHPTJ04030000(서버 1분 조회) 저장값 우선, LS t8463 보완 / 야간: LS t8463(서버 1분 조회) · 선물 프로그램 미제공':'LS t8462 · 주간(D) 일별 금액 · 선물 프로그램 미제공'));
            note = minute ? '분당 한 번 조회합니다. 투자자는 관측 시각의 당일 누적값을 쌓고, 프로그램은 API가 제공하는 원천 분 시각을 사용합니다. 현재 분은 완료 후 표시합니다.' : '기준일의 종합 업종 행과 일자별 프로그램 자료를 사용합니다. 현물은 키움, KOSPI200·KOSDAQ150 선물은 LS t8462 주간(D) 일별 순매수대금입니다. 야간은 합산하지 않으며 선물 프로그램은 미제공입니다.';
        } else if (broker === 'ls' && minute) {
            sources = [...rows(people, 'REST API', 'LS t1602 · 현물 U001/U301 · 선물 900/901'), ...rows(['프로그램'], 'REST API', 'LS t1662 · 현물만 제공')];
            note = '서버가 장중 REST로 조회해 저장합니다(투자자 30초, 프로그램 1분). 원천 시각 기준 분당 마지막 누적값을 사용합니다. 현물 투자자는 통합시장입니다. 프로그램은 추가 검증 안내를 유지하며, 선물 BMT의 대상·단위·누적 여부는 별도 검증 상태를 따릅니다. 선물 프로그램은 미제공입니다.';
        } else if (broker === 'ls') {
            sources = [...rows(people,'REST API','현물: LS t1665 · KRX+NXT 통합 / 선물: LS t8462 · 주간(D)'),...rows(['프로그램'],'REST API','현물: LS t1633 · KRX+NXT 통합 / 선물: 미제공')];
            note = 'LS 일별 순매수대금입니다. 투자자는 수치·일별 금액(sa_08/sa_17/sa_18), 프로그램은 금액·수치·일별 전체순매수(tot3)를 사용합니다. 선물은 t8462 주간(D) 일별 순매수대금이며 야간은 합산하지 않습니다. 선물 프로그램은 미제공입니다. LS 미제공 날짜는 결측이며 다른 증권사로 대체하지 않습니다.';
        } else {
            sources = [...rows(people, 'REST API', minute ? '한투 FHPTJ04030000' : '한투 FHPTJ04040000'), ...rows(['프로그램'], 'REST API', minute ? '한투 FHPPG04600101 · 통합' : '한투 FHPPG04600001 · 통합')];
            note = `${minute ? '분당 한 번 조회합니다. 투자자는 원천 시각이 없어 REST 관측 시각을 기록하고, 프로그램은 API의 원천 시각을 사용합니다. 선물 프로그램은 미제공입니다.' : '각 거래일의 순매수대금입니다. 일봉은 코스피·코스닥 현물만 제공합니다.'} 투자자의 KRX+NXT 통합 집계 여부는 미확인이고, 프로그램은 통합시장 자료입니다.`;
        }
        return { sources, unit: `현물 네 항목은 모두 순매수대금이며 화면 단위는 억원입니다. 수량(주·계약)이 아닙니다. 내부 백만원 값을 100으로 나눠 표시합니다.${broker === 'ls' && minute ? ' LS 현물 투자자 원본 억원은 저장 시 백만원으로 환산합니다. 선물의 대상·단위는 별도 검증 안내를 확인하세요.' : ''}`, note,
            candles: '키움증권 · 코스피/코스닥 현물지수 캔들입니다. 일봉 ka20006, 분봉 ka20005를 사용합니다. 한투·LS 카드도 같은 키움 가격 원천을 공유합니다. 선물을 선택해도 아래 캔들은 해당 코스피/코스닥 현물지수이며 선물 가격이 아닙니다.',
            extra: minute ? '당일 누적 순매수대금이며 1분 동안 새로 매수한 금액이 아닙니다. 투자자 관측 이력은 수집한 시점부터 쌓이며, 프로그램 과거 보완 여부는 각 원천의 제공 범위를 따릅니다.' : '가격과 수급의 제공 기간이 다르면 일부 날짜는 수급이 미제공일 수 있습니다.' };
    }
    function marketScope(kind, broker, mode) {
        if (kind === 'marketTest') return mode === 'minute' ? '현물: 키움 KRX+NXT 통합(stex_tp=3) / 선물: KRX 파생시장 주간 + 야간 · 프로그램 미제공' : '현물: LS KRX+NXT 통합(exchgubun=U) / 선물: KRX 주간(D), 야간 제외 · 프로그램 미제공';
        if (kind === 'concentration') return '종목: KRX+NXT 통합 / 시장 분모: 업종지수 기준, KRX+NXT 통합 집계 여부 미확인';
        if (kind === 'turnover') return 'KOSPI·KOSDAQ 업종지수 기준 / KRX+NXT 통합 집계 여부 미확인';
        if (kind === 'strength') return '종목: 키움 통합(_AL, KRX+NXT) · 분봉 08:00~20:00 · 2026-12-07까지 저장분은 KRX 정규장';
        if (kind === 'breadth') return mode === 'minute' ? 'ADR: 키움 장중 상승·하락 수 · 신고/신저: 보통주, KRX+NXT 통합(stex_tp=3)' : 'ADR: 거래소 공식 상승·하락 수(LS) · 신고/신저: 보통주, KRX+NXT 통합 (과거 일봉 계산과 키움 마감 목록 모두)';
        if (kind === 'futures') return '주식선물(KRX 파생시장) · 기초 종목 단위, 월물 합산 · 야간 거래 없음';
        if (kind === 'stock') {
            if (broker === 'kis') return mode === 'minute'
                ? '외국인·기관 가집계: KRX / 개인: 미제공 / 프로그램: KRX+NXT 통합'
                : '개인·외국인·기관: KRX / 프로그램: KRX+NXT 통합';
            return broker === 'ls' ? '투자자 추정치·프로그램: KRX+NXT 통합(exchgubun=U · t1717·t1637)' : '투자자·프로그램: KRX+NXT 통합(종목코드 _AL)';
        }
        if (broker === 'kiwoom') return mode === 'minute' ? '현물: 키움 KRX+NXT 통합(stex_tp=3) / 선물: 한투 별도 파생시장 · 프로그램 미제공' : '현물: 키움 KRX+NXT 통합(stex_tp=3) / 선물: LS KRX 주간(D), 야간 제외 · 프로그램 미제공';
        if (broker === 'ls') return mode === 'minute'
            ? '현물 투자자·프로그램: KRX+NXT 통합(t1602·t1662) / 선물 t1602(900/901): 별도 파생시장, 대상·단위 검증 안내 확인'
            : '현물 투자자·프로그램: KRX+NXT 통합(exchgubun=U) / 선물 일봉: KRX 주간(D), 야간 제외 · 프로그램 미제공';
        return '현물 투자자: KRX+NXT 통합 여부 미확인 / 현물 프로그램: 통합(UN) / 선물: 별도 파생시장, 프로그램 미제공';
    }
    function attach(panel, kind, broker) {
        if (panel.querySelector('.supply-info-button')) return;
        const id = `${panel.id}Guide`, title = panel.querySelector('h2').textContent;
        panel.classList.add('rank-data-guide-card');
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'chart-info-button supply-info-button'; button.textContent = 'i';
        button.setAttribute('aria-label', `${title} 데이터 안내`); button.setAttribute('aria-controls', id); button.setAttribute('aria-expanded', 'false');
        const guide = document.createElement('section'); guide.id = id; guide.className = 'volatility-guide sentiment-guide supply-data-guide';
        guide.setAttribute('role', 'region'); guide.setAttribute('aria-label', `${title} 데이터 안내`); guide.hidden = true;
        const tabs = document.createElement('div'); tabs.className = 'chart-guide-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '조회 주기별 데이터 안내');
        const contents = [];
        for (const [mode, text] of [['day', '일봉'], ['minute', '1분봉']]) {
            const tab = document.createElement('button'); tab.type = 'button'; tab.textContent = text; tab.dataset.guideMode = mode;
            tab.id = `${id}${mode}Tab`; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', `${id}${mode}`); tabs.append(tab);
            const content = document.createElement('div'); content.id = `${id}${mode}`; content.setAttribute('role', 'tabpanel'); content.setAttribute('aria-labelledby', tab.id); content.tabIndex = 0;
            const selectedBroker = broker==='combined' && kind==='market' ? mode==='minute'?'kiwoom':'ls' : broker==='combined' ? mode==='minute'?(kind==='stock'?'kis':'ls'):'kiwoom' : window.rankIndependentClient && mode === 'minute' ? kind === 'concentration' ? 'ls' : kind === 'stock' ? 'kis' : broker : broker;
            const spec = description(kind, selectedBroker, mode);
            if(kind==='concentration' && mode==='minute')spec.extra += ' 파란 선은 해당 분의 쏠림율, 주황 선은 당일 누적 종목 거래대금 ÷ 당일 누적 시장 거래대금 ×100입니다. 분별 비율의 합계가 아닙니다. 날짜가 바뀌면 누적을 초기화하며, 장 시작 누적 자료를 확보하지 못한 구간은 미제공입니다.';
            if(kind==='concentration' && selectedBroker==='ls' && mode==='minute')spec.extra += ' LS 시장 REST의 15:30 마감봉은 사후 집계 금액이 반영될 수 있어 한투의 해당 시각 누적 차분과 값이 다를 수 있습니다. 타사 값으로 보정하지 않습니다.';
            const heading = document.createElement('h3'); heading.textContent = `${title} · ${text}`; content.append(heading);
            const unit = document.createElement('p'); unit.className = 'sentiment-guide-note'; unit.textContent = spec.unit; content.append(unit);
            const summaryTitle = document.createElement('h4'); summaryTitle.textContent = '일봉·분봉 수신 방식'; content.append(summaryTitle);
            const summary = document.createElement('dl'); summary.className = 'supply-source-list chart-transport-summary';
            for (const [period, label] of [['day','일봉'],['minute','1분봉']]) {
                const periodBroker = broker==='combined' && kind==='market' ? period==='minute'?'kiwoom':'ls' : broker==='combined' ? period==='minute'?(kind==='stock'?'kis':'ls'):'kiwoom' : window.rankIndependentClient && period === 'minute' ? kind === 'concentration' ? 'ls' : kind === 'stock' ? 'kis' : broker : broker;
                const periodSpec = description(kind, periodBroker, period);
                const term = document.createElement('dt'); term.textContent = label;
                const detail = document.createElement('dd');
                detail.textContent = periodSpec.sources.map(source => `${source.label}: ${source.transport} (${source.source})`).join(' / ') + ' · 시장 범위: ' + marketScope(kind, periodBroker, period);
                summary.append(term, detail);
            }
            content.append(summary);
            const detailsTitle = document.createElement('h4'); detailsTitle.textContent = `${text} 항목별 원천`; content.append(detailsTitle);
            const list = document.createElement('dl'); list.className = 'supply-source-list';
            for (const source of spec.sources) {
                const term = document.createElement('dt'); term.textContent = source.label;
                const detail = document.createElement('dd'); detail.textContent = `${source.transport} · ${source.source}`; list.append(term, detail);
            }
            content.append(list);
            for (const [label, text] of [['시장 범위', marketScope(kind, selectedBroker, mode)], ['집계·갱신', spec.note], ['캔들 출처', spec.candles], ['읽는 방법', spec.extra], ['비교 시 참고', spec.comparison || '양수는 순매수, 음수는 순매도입니다. 프로그램은 투자자 구분과 겹칠 수 있으므로 개인·외국인·기관과 더하지 않습니다. 결측·미제공 구간은 실제 0과 구별하며 임의로 채우지 않습니다.']]) {
                const h = document.createElement('h4'), p = document.createElement('p'); h.textContent = label; p.textContent = text; content.append(h, p);
            }
            const notes = document.createElement('section'); notes.hidden = true;
            const notesTitle = document.createElement('h4'); notesTitle.textContent = '원천 자료 참고';
            const notesText = document.createElement('p'); notesText.dataset.loadingNotes = mode;
            notes.append(notesTitle, notesText); content.append(notes);
            contents.push(content);
        }
        guide.append(tabs, ...contents); panel.append(button, guide);
        const tabButtons = [...tabs.children];
        function select(mode) { tabButtons.forEach((tab, i) => { const active = tab.dataset.guideMode === mode; tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1; contents[i].hidden = !active; }); guide.scrollTop = 0; }
        tabButtons.forEach((tab, i) => {
            tab.addEventListener('click', () => select(tab.dataset.guideMode));
            tab.addEventListener('keydown', event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault(); const next = tabButtons[event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (i + 1) % 2]; select(next.dataset.guideMode); next.focus();
            });
        });
        let timer, pinned = false;
        function hide() { clearTimeout(timer); pinned = false; guide.hidden = true; guide.classList.remove('is-visible'); button.setAttribute('aria-expanded', 'false'); }
        function show() {
            clearTimeout(timer);
            if (guide.hidden) {
                const active = panel.querySelector('[data-mode].active,[data-chart-mode].active,[data-breadth-mode].active');
                select((active?.dataset.mode || active?.dataset.chartMode || active?.dataset.breadthMode || panel.dataset.chartMode) === 'minute' ? 'minute' : 'day');
            }
            document.dispatchEvent(new CustomEvent('rank-supply-guide-open', { detail: panel.id }));
            guide.style.top = `${button.getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 8}px`;
            guide.hidden = false; guide.classList.add('is-visible'); button.setAttribute('aria-expanded', 'true');
        }
        function scheduleHide() { clearTimeout(timer); if (!pinned) timer = setTimeout(() => { if (!guide.contains(document.activeElement) && document.activeElement !== button) hide(); }, 150); }
        button.addEventListener('mouseenter', show); button.addEventListener('focus', show);
        button.addEventListener('mouseleave', scheduleHide); button.addEventListener('blur', scheduleHide);
        button.addEventListener('click', () => { if (pinned) hide(); else { pinned = true; show(); } });
        guide.addEventListener('mouseenter', () => clearTimeout(timer)); guide.addEventListener('mouseleave', scheduleHide);
        guide.addEventListener('focusin', () => clearTimeout(timer)); guide.addEventListener('focusout', scheduleHide);
        document.addEventListener('pointerdown', event => { if (!guide.hidden && !guide.contains(event.target) && !button.contains(event.target)) hide(); });
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && !guide.hidden && !document.querySelector('.chart-guide-editor[open]')) { const returnFocus = guide.contains(document.activeElement); hide(); if (returnFocus) { button.focus(); hide(); } } });
        document.addEventListener('rank-supply-guide-open', event => { if (event.detail !== panel.id) hide(); });
        select('day');
        makeEditable(button, guide, () => { pinned = true; show(); });
    }
    function loadingWarnings(panel, mode, warnings = []) {
        const runtime = [], notes = [];
        for (const text of warnings.flatMap(text => String(text).split(/\s+·\s+/))) {
            const policy = /미제공 구간은.*결측|가격 캔들은|^가격 캔들/.test(text);
            const incident = !policy && /실패|오류|초과|지연|재시도|조회 한도|원천 0 응답|일부.*(?:자료|구간|조회|미제공)|과거.*(?:미완료|미확보)|누락/.test(text);
            const explanatory = policy || /출처:|표시 단위|금액:|^캔들|^가격 캔들|통합|KRX|NXT|웹소켓|REST|관측한|누적값|원천 분 시각|추정치|추가 검증 중|^장중 개인 미제공|비정기 갱신|선물 프로그램.*미제공|수집 이전/.test(text);
            (explanatory && !incident ? notes : runtime).push(text);
        }
        const guide = document.getElementById(panel.id + 'Guide');
        const content = guide?.querySelector('[data-loading-notes="' + mode + '"]');
        if (content) { content.textContent = notes.join(' · '); content.parentElement.hidden = !notes.length; }
        return runtime;
    }
    window.RankSupplyGuide = { loadingWarnings, attach, makeEditable, getEdits: () => ({ ...edits }), applyEdits };
})();
