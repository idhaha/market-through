# 공용 모듈 목록 (같은 기능이 필요하면 새로 만들지 말고 여기 것을 쓴다)

같은 조건을 화면·서버마다 따로 쓰다가 동작이 갈라져 사고가 난 적이 있어(2026-12-28 어제 종목이 전고 돌파 표에 남음, 멀티 차트 자동완성이 한글을 칠 때 깜박임) 공용 모듈로 모았다. 아래 기능이 필요하면 해당 모듈을 쓰고, 동작을 바꿀 때는 모듈 한 곳만 고친다. 새 공용 모듈을 만들면 이 문서에 한 항목을 더한다.

## 1. 오늘 거래된 값인지 가리기 — `quote-trade.js` (서버)

- **필요할 때:** 키움 ka10095(현재가·거래량·날짜 `dt`) 값을 "오늘 값"으로 쓰는 모든 곳. 판정, 기록, 저장, 일봉에 오늘 봉을 붙이는 일.
- **쓰는 법:** `const { tradeState } = require('./quote-trade')` → `tradeState({ volume, dt, today })`. `today`는 `'YYYYMMDD'`. 값을 안 주면 그 항목은 확인하지 않는다.
  - `'stale'` 날짜가 오늘이 아니다 · `'untraded'` 거래량 0 · `'traded'` 거래량 > 0 · `'unknown'` 거래량 항목 없음.
  - 쓰는 쪽이 정한다: 판정 · 분 기록은 `stale` · `untraded`를 오늘 값에서 빼고 `unknown`은 거래된 것으로 본다. 체결강도 수집은 `traded`일 때만 저장한다.
- **왜:** 장 시작 직후와 거래정지 종목의 ka10095 값은 어제 종가다. 그대로 쓰면 어제 전고 돌파 종목이 표에 남고, 분 기록·체결강도에 어제 값이 섞인다.
- **지금 쓰는 곳:** `watchlist-screen.js`(전고 돌파 판정) · `watchlist-minutes.js`(멀티 차트 분 기록) · `strength-service.js`(체결강도 장중 수집) · `server.js`(분 기록 날짜 거름).
- **시험:** `dev/tests/quote-trade.test.cjs`. 체결강도 수집을 고쳤다면 `dev/tests/strength-service.test.cjs`도 돌린다.

## 2. 종목 이름·코드 자동완성 상자 — `public/stock-suggest.js` (화면)

- **필요할 때:** 입력칸에 종목명·코드를 치면 서버에서 찾아 목록을 보여 주고 고르게 하는 모든 화면.
- **쓰는 법:** 화면에서 `stock-suggest.js`를 쓰는 스크립트보다 먼저 불러온다(`defer` 순서). `window.StockSuggest.attach({ input, list, load, pick, submit?, busy?, isActive?, onError?, id?, delay?, closeOnBlur?, render? })` — `load(text)`는 `[{ code, name }]`를 돌려주고 `pick(stock)`이 고른 항목을 처리한다. 반환값의 `reset()`(창을 열고 닫을 때·저장한 뒤), `begin()`/`valid(번호)`(직접 찾을 때 늦은 답 버리기). 한글 자모를 뺀 검색어가 필요하면 `StockSuggest.query(text)`.
- **하지 말 것:** `<datalist>` 사용(앱 창 WebView2에서 안 뜨거나 크기가 흔들린다), 자동완성 로직 복사.
- **왜:** 한글을 치는 중인 글자(조합 중 자모)를 검색어에서 빼고, 검색어가 같으면 목록을 두고, 조합 중 Enter·Esc를 건드리지 않는 처리가 이 한 곳에 있다.
- **지금 쓰는 곳:** 수급 "종목 추가"(`rank-supply-chart.js`), 멀티 차트의 종목 직접 입력(`multi-tracking.js`). 멀티 트래킹 핀 수동 추가는 `StockSuggest.query`만 쓴다.
- **불러오는 화면:** `index.html` · `rank-independent.html` · `multi-chart.html` · `multi-tracking.html`. 새 화면에서 `rank-supply-chart.js`나 `multi-tracking.js`를 쓰면 같이 넣는다.
- **시험:** `dev/tests/rank-supply.test.cjs` · `dev/tests/stock-selection-sync.cjs` · `dev/tests/multi-chart-browser.test.cjs`(시험 화면에도 이 스크립트를 함께 넣어야 한다).

## 3. 쉼표로 여러 테마 쓰는 입력칸(맨 앞이 대표, 굵게) — `public/theme-input.js` (화면)

- **필요할 때:** 한 종목에 테마를 쉼표로 여러 개 적게 하는 입력칸. 맨 앞 테마가 대표이며 입력하는 즉시 굵게 보여야 할 때.
- **쓰는 법:** `window.ThemeInput.create({ value, placeholder, maxLength, label, className })`가 `input`처럼 `value` · `disabled` · `change`를 쓰는 칸을 돌려준다. 파일이 없으면 보통 `<input>`으로 대신한다(쓰는 쪽에 대체 코드가 있다).
- **지금 쓰는 곳:** 수급 "종목 추가" 창(`rank-supply-chart.js`), 메인창 테마 편집 창(`theme-manager.js`).
- **시험:** `dev/tests/theme-manager-browser.test.cjs`.

## 4. 테마 색(테두리 · 칸 배경) — `public/theme-palette.js` · `public/theme-colors.js` (화면) · `/api/theme-colors` (서버)

- **필요할 때:** 테마마다 같은 색을 보여야 하는 곳(멀티 차트 · 멀티 트래킹의 테마 테두리, 순위 표의 테마 칸 배경). 새 화면에서 테마 색이 필요하면 색을 새로 정하지 말고 이 모듈을 쓴다.
- **쓰는 법:** `window.ThemePalette`(색 12개, `hexOf(colors, theme)`, 새 테마 번호 `assign(colors, theme)`, 이웃 색상이 60도 이상 떨어지게 고르는 `separate(colors, themes)`)는 계산만 한다. 색 번호는 서버 설정 파일 `multiTracking['theme-colors']`({ 테마: 번호 })에 한 곳으로 저장되고 `GET/PUT /api/theme-colors`(PUT은 새 테마만 더함)로 읽고 쓴다. 표의 테마 칸(`td.theme-cell`, `data-sort-value`=대표 테마)은 `theme-colors.js`가 표가 바뀔 때마다 `--tc`와 `themed` 클래스를 넣어 칠한다.
- **하지 말 것:** 팔레트 · 색 고르는 규칙을 다른 파일에 복사. 색 번호를 다른 저장소에 두기.
- **지금 쓰는 곳:** `multi-tracking.js`(테두리, 멀티 차트 포함), 메인 화면 순위 표 4개(`index.html`의 `theme-colors.js`). 독립창(`rank-independent.html`)은 서버를 직접 부르지 못해 아직 안 쓴다.
- **시험:** `dev/tests/theme-colors-browser.test.cjs` · `dev/tests/theme-colors-api.test.cjs` · `dev/tests/multi-tracking-browser.test.cjs`.

## 5. 새로 잡힌 종목 깜박임 — `new-alert.js` (서버) · `/api/watchlist_alert_ack` · `/api/multi-tracking/chart-alert-ack`

- **필요할 때:** 목록(표 · 카드)에 "이번에 새로 들어온 종목"을 눈에 띄게 하고, 한 화면에서 눌러 확인하면 다른 화면도 같이 멈추게 할 때.
- **쓰는 법:** 판정과 확인 상태는 서버가 한 곳(`server.js`의 `breakoutState.alerts`, `new-alert.js`의 `createBoard`)에서 기억한다. 표를 계산할 때 `alerts.update(표 조건 key, 날짜, 종목코드들)`를 부르면 같은 key로 처음 받은 목록은 기준으로만 삼고 그 뒤에 새로 들어온 종목만 켜진다. 표(`/api/watchlist_rank`의 `alerts`)와 멀티 차트(`chart-overview`의 종목별 `alert`)는 서버가 알려 준 종목만 깜박이고, 눌러서 확인하면 위 두 `*-ack` 주소로 서버에 알린다(모든 표 조건에서 그 종목이 꺼지고 `rev`가 올라 다른 화면이 다시 읽는다). 모양은 CSS `.alert-new`(표 행 `style.css`의 `alertBlink`, 멀티 차트 카드 `multi-tracking.css`의 `tileBlink`)이며 색은 `--tc`/`--c`(테마 색)를 쓴다.
- **하지 말 것:** 새 종목 판정을 화면마다 따로 구현. 확인 상태를 화면에만 두기(서버를 재시작하면 그때 목록이 새 기준이 된다).
- **지금 쓰는 곳:** 메인 화면 전고 돌파 표(`app.js`의 `window.watchlistAlerts`는 서버 값을 받아 그리기만 한다), 멀티 차트(`public/multi-tracking.js`).
- **시험:** `dev/tests/watchlist-screen.test.cjs`(서버 판정) · `dev/tests/new-alert-browser.test.cjs` · `dev/tests/multi-chart-browser.test.cjs`.
