// 경기 탭 '선행 신호' 소탭 (2026-11-29).
// 자료는 서버 저장분만 읽는다(같은 자료를 두 곳에서 받지 않는다):
//  - 하이일드 스프레드 · CNN Fear & Greed: /api/risk/sentiment (트레이딩 탭과 같은 data/volatility 저장분)
//  - VIX · VKOSPI: /api/risk/volatility (같은 저장분)
//  - 미국 장단기 금리차 10년 − 2년: /api/fred DGS10 · DGS2 10y (금리/환율 탭과 같은 data/macro-series 저장분)
//  - fred: 지표 → /api/fred <id> 10y, ecos: 지표 → /api/ecos 월별(cycle=M) (같은 data/macro-series 저장소, 2026-11-29)
//    갱신 주기: 화면을 열 때 받은 지 1시간 지난 계열만 최근분을 다시 받고, 매일 07:20 KST에 최근 30일 안에 본 계열의
//    전체 기간을 다시 받는다(발표 뒤 수정 반영). 발표 주기는 freq(D 일 · W 주 · M 월).
//  - yoy: 월 값을 전년 같은 달 대비 증가율(%)로 바꿔 판정한다.
// 달마다 일별 값을 평균 내고, 직전 3개월 평균과 비교해 '개선 / 보합 / 악화'로 칠한다.
(function (root) {
    const MONTHS = 24; // 최근 2년(진행 중인 달 포함)
    // 중요한 분류가 위, 같은 분류 안에서도 중요한 지표가 위(2026-11-29). key: 분류에서 가장 중요한 지표(★).
    // Invesco 틀(경기선행지수 + 위험 선호)에 바로 쓰이는 분류를 먼저 두고, 앞서는 기간이 길어 시점이 덜 맞는 금리, 실물 쪽 선행 지표 순으로 둔다.
    // pending 지표는 아직 자료를 연결하지 않은 자리다(source = 후보 자료). 연결하면 pending · source를 지우고 loadSeries에 넣는다.
    const INDICATORS = [
        { id: 'cli_us', freq: 'M', fred: 'USALOLITOAASTSAM', url: 'https://fred.stlouisfed.org/series/USALOLITOAASTSAM', key: true, group: '경기선행지수', name: 'OECD 경기선행지수 미국', sub: 'OECD CLI, 100 = 장기추세', unit: '', digits: 2, better: 'high', rule: { type: 'trend', line: 100 },
            desc: '몇 달 뒤 미국 경기가 평소(장기추세 100)보다 위인지 아래인지 보여 준다. 100 이상이면서 전달보다 오르면 개선, 100 미만이면서 내리면 악화, 그 밖은 보합.' },
        { id: 'cli_kr', freq: 'M', ecos: ['901Y067', 'I16E'], url: 'https://kosis.kr/visual/bcc/index/index.do?language=kor&mb=N', group: '경기선행지수', name: '한국 선행지수 순환변동치', sub: '통계청, 100 = 장기추세', unit: '', digits: 1, better: 'high', rule: { type: 'trend', line: 100 },
            desc: '한국 경기의 몇 달 뒤 방향. 판정 방법은 OECD 경기선행지수와 같다.' },
        { id: 'hy', freq: 'D', url: 'https://fred.stlouisfed.org/series/BAMLH0A0HYM2', key: true, group: '신용', name: '하이일드 스프레드', sub: 'ICE BofA US HY OAS', unit: '%p', digits: 2, better: 'low', rule: { type: 'delta', band: 0.25 },
            desc: '투기등급 회사채 금리 − 국채 금리. 벌어지면 신용 위험을 크게 본다는 뜻이다. 직전 3개월 평균보다 0.25%p 이상 벌어지면 악화, 좁혀지면 개선.' },
        { id: 'nfci', freq: 'W', fred: 'NFCI', url: 'https://fred.stlouisfed.org/series/NFCI', group: '신용', name: '시카고 연준 금융여건지수', sub: 'NFCI, 0 = 평균', unit: '', digits: 2, better: 'low', rule: { type: 'delta', band: 0.1 },
            desc: '돈을 빌리기 어려운 정도. 0보다 크면 평소보다 빡빡하다. 직전 3개월 평균보다 0.1 이상 오르면 악화, 내리면 개선.' },
        { id: 'vix', freq: 'D', url: 'https://www.cboe.com/tradable_products/vix/', key: true, group: '시장 가격', name: 'VIX', sub: '미국 S&P 500 기대 변동성', unit: '', digits: 2, better: 'low', rule: { type: 'ratio', band: 0.15 },
            desc: '옵션 가격에 담긴 미국 증시의 앞으로 30일 기대 변동성. 직전 3개월 평균보다 15% 이상 높으면 악화, 낮으면 개선.' },
        { id: 'vkospi', freq: 'D', url: 'https://kr.investing.com/indices/kospi-volatility', group: '시장 가격', name: 'VKOSPI', sub: '코스피200 기대 변동성', unit: '', digits: 2, better: 'low', rule: { type: 'ratio', band: 0.15 },
            desc: '한국 증시의 기대 변동성. 판정 방법은 VIX와 같다.' },
        { id: 'cyc_def', freq: 'D', url: 'https://stockcharts.com/h-sc/ui?s=XLY:XLP', group: '시장 가격', name: '경기민감주 ÷ 방어주', sub: '미국 경기소비재 ÷ 필수소비재', unit: '', digits: 2, better: 'high', rule: { type: 'ratio', band: 0.03 }, pending: true, source: '원천 미정 · 미국 업종 ETF 종가(XLY ÷ XLP)',
            desc: '경기에 민감한 주식이 방어주보다 강한지. 직전 3개월 평균보다 3% 이상 오르면 개선, 내리면 악화.' },
        { id: 'cu_au', freq: 'D', url: 'https://stockcharts.com/h-sc/ui?s=$COPPER:$GOLD', group: '시장 가격', name: '구리 ÷ 금', sub: '실물 수요 ÷ 안전 자산, ×1000', unit: '', digits: 2, scale: 1000, better: 'high', rule: { type: 'ratio', band: 0.05 }, pending: true, source: '원천 미정 · 구리 · 금 시세(FRED에 금 시세 없음)',
            desc: '공장에 쓰이는 구리가 안전 자산인 금보다 강하면 경기 기대가 높다는 뜻이다. 직전 3개월 평균보다 5% 이상 오르면 개선, 내리면 악화.' },
        { id: 'fg', freq: 'D', url: 'https://edition.cnn.com/markets/fear-and-greed', group: '시장 가격', name: 'CNN Fear & Greed', sub: '투자 심리 0~100', unit: '', digits: 0, better: 'high', rule: { type: 'delta', band: 10 },
            desc: '0에 가까울수록 공포, 100에 가까울수록 탐욕. 직전 3개월 평균보다 10 이상 오르면 개선, 내리면 악화.' },
        { id: 'term3m', freq: 'D', fred: 'T10Y3M', url: 'https://fred.stlouisfed.org/series/T10Y3M', key: true, group: '금리', name: '미국 장단기 금리차 (3개월)', sub: '국채 10년 − 3개월', unit: '%p', digits: 2, better: 'high', rule: { type: 'level', bad: 0, good: 0.5 },
            desc: '미국 연준 연구에서 경기침체 예측에 가장 많이 쓰는 금리차. 판정 방법은 10년 − 2년과 같다.' },
        { id: 'term', freq: 'D', url: 'https://fred.stlouisfed.org/series/T10Y2Y', group: '금리', name: '미국 장단기 금리차', sub: '국채 10년 − 2년', unit: '%p', digits: 2, better: 'high', rule: { type: 'level', bad: 0, good: 0.5 },
            desc: '0보다 작으면(역전) 악화, 0.5%p 이상이면 개선, 그 사이는 보합. 역전은 1~2년 뒤 경기침체에 앞선 경우가 많았다.' },
        { id: 'ism_no', freq: 'M', url: 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-report-on-business/', key: true, group: '심리', name: 'ISM 제조업 신규주문', sub: '50 = 늘고 줄어드는 경계', unit: '', digits: 1, better: 'high', rule: { type: 'level', bad: 48, good: 52 }, pending: true, source: '원천 미정 · ISM 발표치(무료 API 없음)',
            desc: '기업이 받는 새 주문. 52 이상이면 개선, 48 미만이면 악화, 그 사이는 보합.' },
        { id: 'umcsent', freq: 'M', fred: 'UMCSENT', url: 'https://fred.stlouisfed.org/series/UMCSENT', group: '심리', name: '미시간대 소비자심리', sub: '1966년 = 100', unit: '', digits: 1, better: 'high', rule: { type: 'delta', band: 5 },
            desc: '가계의 경기 기대. 직전 3개월 평균보다 5 이상 오르면 개선, 내리면 악화.' },
        { id: 'icsa', freq: 'W', fred: 'ICSA', url: 'https://fred.stlouisfed.org/series/ICSA', key: true, group: '고용 · 주택', name: '미국 신규 실업수당 청구', sub: '주간, 천 건', unit: '', digits: 0, scale: 0.001, better: 'low', rule: { type: 'ratio', band: 0.1 },
            desc: '새로 일자리를 잃은 사람 수. 직전 3개월 평균보다 10% 이상 늘면 악화, 줄면 개선.' },
        { id: 'permit', freq: 'M', fred: 'PERMIT', url: 'https://fred.stlouisfed.org/series/PERMIT', group: '고용 · 주택', name: '미국 주택 착공 허가', sub: '연율, 천 호', unit: '', digits: 0, better: 'high', rule: { type: 'ratio', band: 0.05 },
            desc: '앞으로 지을 집. 금리에 가장 먼저 반응하는 실물 지표다. 직전 3개월 평균보다 5% 이상 늘면 개선, 줄면 악화.' },
        { id: 'kr_export', freq: 'M', ecos: ['901Y118', 'T002'], yoy: true, url: 'https://tradedata.go.kr/', key: true, group: '수출', name: '한국 수출 증가율', sub: '전년 같은 달 대비', unit: '%', digits: 1, better: 'high', rule: { type: 'level', bad: 0, good: 5 },
            desc: '세계 경기에 먼저 반응하는 한국 수출. 0% 미만이면 악화, 5% 이상이면 개선, 그 사이는 보합.' }
    ];
    const STATE_LABEL = { good: '개선', flat: '보합', bad: '악화' };

    const monthOf = date => String(date).slice(0, 7);
    function monthlyAverages(points) {
        const sums = new Map();
        for (const point of points || []) {
            const value = Number(point?.value);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(String(point?.date)) || !Number.isFinite(value)) continue;
            const key = monthOf(point.date), entry = sums.get(key) || { sum: 0, count: 0 };
            entry.sum += value; entry.count += 1; sums.set(key, entry);
        }
        return new Map([...sums].map(([key, { sum, count }]) => [key, sum / count]));
    }
    function shiftMonth(key, delta) {
        const [year, month] = key.split('-').map(Number), index = year * 12 + (month - 1) + delta;
        return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
    }
    // Daily difference of two series on the dates both have (10년 − 2년).
    function differencePoints(a, b) {
        const right = new Map((b || []).map(point => [point.date, Number(point.value)]));
        return (a || []).filter(point => right.has(point.date) && Number.isFinite(Number(point.value)) && Number.isFinite(right.get(point.date)))
            .map(point => ({ date: point.date, value: Number(point.value) - right.get(point.date) }));
    }
    // 월 값 → 전년 같은 달 대비 증가율(%). 날짜는 그 달 1일.
    function yearOverYear(points) {
        const byMonth = monthlyAverages(points);
        return [...byMonth].filter(([key]) => Number.isFinite(byMonth.get(shiftMonth(key, -12))) && byMonth.get(shiftMonth(key, -12)) !== 0)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => ({ date: key + '-01', value: (value / byMonth.get(shiftMonth(key, -12)) - 1) * 100 }));
    }
    // 최근 값(마지막 하루 · 한 주 · 한 달 값)을 같은 규칙으로 판정한다: 그 달의 평균 자리에 최근 값을 넣어 직전 3개월(추세는 전달)과 비교(2026-11-29).
    function classifyLatest(indicator, averages, last) {
        const value = Number(last?.value);
        if (!last || !Number.isFinite(value)) return null;
        const map = new Map(averages); map.set(monthOf(last.date), value);
        return classify(indicator, map, monthOf(last.date)).state;
    }
    function classify(indicator, averages, key) {
        const value = averages.get(key);
        if (!Number.isFinite(value)) return { value: null, state: null };
        const { rule } = indicator;
        if (rule.type === 'level') return { value, state: value < rule.bad ? 'bad' : value >= rule.good ? 'good' : 'flat' };
        if (rule.type === 'trend') { // 장기추세선(100) 위아래 + 전달보다 오르는지
            const previous = averages.get(shiftMonth(key, -1));
            if (!Number.isFinite(previous)) return { value, state: null };
            return { value, state: value >= rule.line && value > previous ? 'good' : value < rule.line && value < previous ? 'bad' : 'flat' };
        }
        const previous = [1, 2, 3].map(step => averages.get(shiftMonth(key, -step)));
        if (previous.some(item => !Number.isFinite(item))) return { value, state: null };
        const base = previous.reduce((sum, item) => sum + item, 0) / 3;
        const change = rule.type === 'ratio' ? (base ? value / base - 1 : 0) : value - base;
        const rising = change >= rule.band - 1e-9, falling = change <= -rule.band + 1e-9; // 경계값(예: 23/20 − 1)의 소수 오차를 흡수
        const state = !rising && !falling ? 'flat' : (rising === (indicator.better === 'high')) ? 'good' : 'bad';
        return { value, state, base, change };
    }
    // series: { hy: points, vix: points, ... } → months (oldest first) and one row per indicator.
    function buildBoard(series, today) {
        const current = monthOf(today), months = [];
        for (let step = MONTHS - 1; step >= 0; step--) months.push(shiftMonth(current, -step));
        const rows = INDICATORS.map(indicator => {
            const source = indicator.pending ? [] : series[indicator.id] || [];
            const raw = indicator.yoy ? yearOverYear(source) : source;
            const points = indicator.scale ? raw.map(point => ({ ...point, value: Number(point.value) * indicator.scale })) : raw; // 연결 전 지표는 칸 · 개수에 넣지 않는다
            const averages = monthlyAverages(points);
            const last = points.at(-1) || null;
            return { indicator, last, lastState: classifyLatest(indicator, averages, last), cells: months.map(key => ({ month: key, ...classify(indicator, averages, key) })) };
        });
        const summary = months.map((key, index) => {
            const states = rows.map(row => row.cells[index].state).filter(Boolean);
            const good = states.filter(state => state === 'good').length, bad = states.filter(state => state === 'bad').length;
            return { month: key, good, bad, net: good - bad, total: states.length }; // net: 개선 − 악화 (2026-11-29)
        });
        return { months, current, rows, summary };
    }

    // --- 화면 ---
    const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    // 자릿수는 지표마다 통상 보는 대로(digits: 정수 0, 소수 둘째 자리 2 등)(2026-11-29). 아주 크거나 작은 값은 scale로 단위를 맞춘다.
    const format = (indicator, value) => Number.isFinite(value) ? value.toFixed(indicator.digits) + indicator.unit : '—';
    // 표 칸: 폭을 줄이려고 단위(%p 등)는 숫자 아래 줄에 작게 쓴다
    const cellValue = (indicator, value) => value.toFixed(indicator.digits) + (indicator.unit ? `<span class="es-unit">${indicator.unit}</span>` : '');
    const lastDate = (indicator, date) => indicator.freq === 'M' ? `${Number(date.slice(5, 7))}월` : date.slice(5).replace('-', '/');
    // 지표 이름은 원본 자료 화면으로 가는 링크(새 창, ↗)
    const nameLink = indicator => indicator.url ? `<a class="es-link" href="${escapeHtml(indicator.url)}" target="_blank" rel="noopener noreferrer">${indicator.name}<span class="es-ext">↗</span></a>` : indicator.name;
    const FREQ_LABEL = { D: '일별', W: '주별', M: '월별' };
    const monthLabel = (key, current) => `${key.slice(2, 4)}.${key.slice(5)}${key === current ? '*' : ''}`;

    const star = indicator => indicator.key ? '<span class="es-star" title="이 분류에서 가장 중요한 지표">★</span>' : '';
    function renderBoard(host, board, notes) {
        const head = board.months.map(key => `<th scope="col">${monthLabel(key, board.current)}</th>`).join('');
        let lastGroup = '';
        const body = board.rows.map(row => {
            const { indicator } = row, groupCell = indicator.group !== lastGroup
                ? `<th scope="rowgroup" class="es-group es-s1" rowspan="${board.rows.filter(item => item.indicator.group === indicator.group).length}">${indicator.group}</th>` : '';
            lastGroup = indicator.group;
            const cells = row.cells.map(cell => {
                const title = cell.state ? `${STATE_LABEL[cell.state]} · 월평균 ${format(indicator, cell.value)}` : Number.isFinite(cell.value) ? `월평균 ${format(indicator, cell.value)} · 비교할 직전 3개월 자료 없음` : '자료 없음';
                return `<td class="es-cell ${cell.state ? 'es-' + cell.state : Number.isFinite(cell.value) ? 'es-none' : 'es-empty'}" title="${escapeHtml(title)}">${Number.isFinite(cell.value) ? cellValue(indicator, cell.value) : ''}</td>`;
            }).join('');
            if (indicator.pending) {
                const blank = row.cells.map(() => '<td class="es-cell es-pending-cell"></td>').join('');
                return `<tr class="es-pending">${groupCell}<th scope="row" class="es-name es-s2" title="${escapeHtml(`${indicator.desc} (자료 연결 전 · 후보: ${indicator.source})`)}">${star(indicator)}${nameLink(indicator)}<small>${indicator.sub}</small></th>${blank}<td class="es-last es-s3"><small>연결 전</small></td></tr>`;
            }
            const last = row.last ? `${cellValue(indicator, Number(row.last.value))}<small>${lastDate(indicator, row.last.date)}</small>` : '<small>자료 없음</small>';
            return `<tr>${groupCell}<th scope="row" class="es-name es-s2" title="${escapeHtml(indicator.desc)}">${star(indicator)}${nameLink(indicator)}<small>${indicator.sub}</small></th>${cells}<td class="es-last es-s3${row.lastState ? ' es-' + row.lastState : ''}" title="${row.lastState ? `최근 값 기준 ${STATE_LABEL[row.lastState]}` : ''}">${last}</td></tr>`;
        }).join('');
        // 개선 − 악화를 부호와 함께 보이고(+ 초록 · − 빨강), 아래 줄 괄호에 개선 / 악화 개수를 쓴다.
        const signed = net => net > 0 ? '+' + net : net < 0 ? '−' + Math.abs(net) : '0';
        const summary = board.summary.map(item => `<td class="es-sum ${item.net > 0 ? 'es-good-text' : item.net < 0 ? 'es-bad-text' : ''}" title="${item.total ? `개선 ${item.good} · 악화 ${item.bad} · 판정한 지표 ${item.total}` : '판정한 지표 없음'}">${item.total ? `${signed(item.net)}<span class="es-sum-count">(<b class="es-good-text">${item.good}</b> / <b class="es-bad-text">${item.bad}</b>)</span>` : ''}</td>`).join('');
        const rules = INDICATORS.map(indicator => `<li><b>${star(indicator)}${nameLink(indicator)}</b> <span class="es-freq">(${FREQ_LABEL[indicator.freq]})</span>: ${indicator.desc}${indicator.pending ? ` <span class="es-pending-note">(자료 연결 전 · 후보: ${escapeHtml(indicator.source)})</span>` : ''}</li>`).join('');
        host.innerHTML = `
            <p class="es-intro">경기선행지수 · 신용 · 시장 가격 · 금리처럼 경기보다 먼저 움직이는 신호를 달마다 모았다. 중요한 분류와 지표를 위에 두었다. 칸 색은 직전 3개월과 비교한 위험 선호의 방향이다(금리차는 수준). 국면을 자동으로 정하지 않는 참고용 신호판이다.</p>
            <div class="es-legend"><span class="es-chip es-good"></span>개선 <span class="es-chip es-flat"></span>보합 <span class="es-chip es-bad"></span>악화 <span class="es-chip es-none"></span>비교 자료 부족 <span class="es-note"><span class="es-star">★</span> 분류에서 가장 중요한 지표 · ↗ 원본 자료 열기 · * 진행 중인 달은 지금까지의 평균 · 회색 이름은 아직 자료를 연결하지 않은 지표</span></div>
            <div class="es-scroll"><table class="es-table">
                <thead><tr><th scope="col" class="es-s1">분류</th><th scope="col" class="es-s2">지표</th>${head}<th scope="col" class="es-s3">최근 값</th></tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr><th scope="row" colspan="2" class="es-s1 es-sfoot">개선 − 악화<small class="es-sum-count">(개선 / 악화)</small></th>${summary}<td class="es-s3"></td></tr></tfoot>
            </table></div>
            ${notes.length ? `<ul class="es-warnings">${notes.map(note => `<li>${escapeHtml(note)}</li>`).join('')}</ul>` : ''}
            <details class="es-rules"><summary>판정 기준과 자료 출처</summary><ul>${rules}</ul>
                <p>달마다 일별 · 주별 값을 평균 낸다(월별 지표는 그 달 값). 최근 값 칸의 색은 그 달 평균 대신 최근 값 하나를 같은 규칙으로 판정한 것이다. 하이일드 스프레드 · Fear & Greed · VIX · VKOSPI는 트레이딩 탭과 같은 저장 자료(jusikbot, 2023년 10월부터, F&amp;G는 2025년 10월부터), 장단기 금리차 10년 − 2년은 금리/환율 탭과 같은 FRED 저장 자료(DGS10 − DGS2)를 쓴다. 나머지 미국 지표는 FRED, 한국 선행지수 순환변동치(통계청)와 수출금액(전년 같은 달 대비로 계산)은 한국은행 ECOS에서 받아 서버에 저장한다.</p>
                <p>갱신: 화면을 열 때 받은 지 1시간이 지난 계열만 최근분을 다시 받고, 매일 아침 7시 20분에 최근 한 달 안에 본 계열의 전체 기간을 다시 받아 발표 뒤 수정된 값을 반영한다. 월별 지표는 발표가 1~2달 늦어 최근 칸이 비어 있을 수 있다(최근 값 열의 날짜 참고).</p></details>`;
        const scroller = host.querySelector('.es-scroll');
        if (scroller) scroller.scrollLeft = scroller.scrollWidth; // 표가 넓으면 최근 달부터 보이게
    }

    async function getJson(url) {
        const response = await fetch(url, { cache: 'no-store' });
        if (response.status === 202) throw new Error('서버가 처음 자료를 받는 중');
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
        return data;
    }
    // force(새로고침 버튼): FRED · ECOS에 force_refresh=1을 붙여, 저장본이 5분보다 오래됐으면 원천에서 최근분을 받아 와 저장한다.
    // 평소(탭을 열 때)는 저장본이 1시간 안이면 파일 그대로 쓴다. 과거분은 언제나 저장 파일에서 읽는다(macro-series-cache.js).
    async function loadSeries(force = false) {
        const notes = [], fetchStatus = { fresh: 0, stored: 0 };
        const forced = force ? '&force_refresh=1' : '';
        const [risk, sentiment, ten, two] = await Promise.allSettled([
            getJson('/api/risk/volatility?range=all'), getJson('/api/risk/sentiment?range=all'),
            getJson(`/api/fred?series_id=DGS10&period=10y${forced}`), getJson(`/api/fred?series_id=DGS2&period=10y${forced}`)
        ]);
        const pick = (result, id, label) => {
            if (result.status !== 'fulfilled') { notes.push(`${label}: 불러오지 못함 (${result.reason?.message || '오류'})`); return []; }
            const entry = result.value?.series?.[id];
            if (entry?.warning) notes.push(`${label}: ${entry.warning}`);
            if (entry?.error) notes.push(`${label}: ${entry.error}`);
            return entry?.points || [];
        };
        const fred = (result, label) => {
            if (result.status !== 'fulfilled' || !result.value?.success) { notes.push(`${label}: 불러오지 못함 (${result.reason?.message || result.value?.error || '오류'})`); return []; }
            if (result.value.refreshError) notes.push(`${label}: 갱신 실패 · 저장 자료 표시 중`);
            // cacheStatus: fetched · refreshed = 원천에서 방금 받음, 그 밖(cache · refreshing · stale) = 저장 파일 그대로
            if (['fetched', 'refreshed'].includes(result.value.cacheStatus)) fetchStatus.fresh++; else fetchStatus.stored++;
            return result.value.data || [];
        };
        const series = {
            vix: pick(risk, 'vix', 'VIX'), vkospi: pick(risk, 'vkospi', 'VKOSPI'),
            fg: pick(sentiment, 'fear-greed', 'CNN Fear & Greed'), hy: pick(sentiment, 'high-yield-spread', '하이일드 스프레드')
        };
        series.term = differencePoints(fred(ten, '미국 국채 10년(DGS10)'), fred(two, '미국 국채 2년(DGS2)'));
        // FRED · ECOS 지표(같은 data/macro-series 저장소). ECOS는 표가 넓어도 2014년부터면 2년 표 + 전년 대비 + 직전 3개월에 충분하다.
        const today = kstToday().replaceAll('-', '');
        const linked = INDICATORS.filter(indicator => !indicator.pending && (indicator.fred || indicator.ecos));
        const results = await Promise.allSettled(linked.map(indicator => indicator.fred
            ? getJson(`/api/fred?series_id=${indicator.fred}&period=10y${forced}`)
            : getJson(`/api/ecos?table=${indicator.ecos[0]}&item=${indicator.ecos[1]}&cycle=M&start=20140101&end=${today}${forced}`)));
        linked.forEach((indicator, index) => {
            const rows = fred(results[index], indicator.name);
            series[indicator.id] = indicator.ecos
                ? rows.filter(row => /^\d{8}$/.test(String(row.TIME))).map(row => ({ date: `${row.TIME.slice(0, 4)}-${row.TIME.slice(4, 6)}-${row.TIME.slice(6, 8)}`, value: Number(row.DATA_VALUE) }))
                : rows;
        });
        return { series, notes, fetchStatus };
    }
    const kstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    async function load(host, force = false) {
        if (!host || (host.dataset.loaded === 'true' && !force) || host.dataset.loading === 'true') return;
        host.dataset.loading = 'true';
        if (host.dataset.loaded !== 'true') host.innerHTML = '<p class="es-status">선행 신호 자료를 불러오는 중…</p>';
        try {
            const { series, notes, fetchStatus } = await loadSeries(force);
            renderBoard(host, buildBoard(series, kstToday()), notes);
            // 언제 확인했고 FRED · ECOS 계열 중 몇 개를 원천에서 새로 받았는지 보인다(새로고침이 눌렸는지 알 수 있게)
            const time = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            const checked = document.createElement('p');
            checked.className = 'es-checked';
            checked.textContent = `${time} 확인${force ? '(새로고침)' : ''} · FRED · ECOS ${fetchStatus.fresh + fetchStatus.stored}개 계열 중 원천에서 새로 받음 ${fetchStatus.fresh}, 저장 파일 그대로 ${fetchStatus.stored}`;
            host.querySelector('.es-legend')?.after(checked);
            host.dataset.loaded = 'true';
        } catch (error) {
            host.innerHTML = `<p class="es-status es-error">선행 신호를 불러오지 못했습니다: ${escapeHtml(error.message)}</p>`;
        } finally { delete host.dataset.loading; }
    }

    const api = { INDICATORS, monthlyAverages, differencePoints, yearOverYear, classify, classifyLatest, buildBoard, shiftMonth, load };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.EconomySignals = api;
})(typeof window !== 'undefined' ? window : globalThis);
