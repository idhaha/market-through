(() => {
    'use strict';
    // 멀티 트래킹 창의 "i": 받는 자료, 보는 법, 추세 필터와 점의 판정 규칙, 알려진 한계(2026-12-13).
    // 규칙은 docs/MULTI_TRACKING_POLICY.md와 public/multi-tracking.js의 trendOf · slopeOf · trendHits를 따른다. 판정을 바꾸면 이 설명도 함께 고친다.
    const guide = window.MarketThroughGuide;
    if (!guide) return;
    const sources = {
        title: '받는 자료',
        note: [
            '이 창은 증권사를 직접 부르지 않고, 서버가 이미 저장해 둔 파일(과 아직 쓰기 전의 서버 메모리)만 읽습니다. 그래서 이 창을 열어 두어도 증권사 호출 한도를 쓰지 않습니다.',
            '같은 묶음 이름은 트레이딩 탭 "데이터 수집 i"와 같습니다. 거래일 08:00~20:01에는 1분마다 다시 읽고, 그 밖에는 멈춥니다. 창이 숨겨진 동안은 읽지 않고, 다시 보이면 바로 한 번 읽습니다.'
        ],
        head: ['항목', '증권사 · TR', '방식', '읽는 저장 폴더'],
        sections: [[null, [
            ['순위 종목 목록', '키움 ka10032(거래대금 상위) · ka00198(실시간 조회 순위)', '트레이딩 탭의 두 표를 관리자 화면이 조회할 때 서버가 그 결과를 기억합니다(서버가 다시 시작하면 비어 있다가 표가 다시 조회될 때 채워짐)', '저장 안 함 (서버 메모리)'],
            ['등록 종목 · 테마 · 순서', '없음 (종목수급 등록 목록)', '종목추가 창과 같은 목록을 읽고, 이 창의 테마 · 순서 변경은 그 목록을 바꿉니다', 'supply (watchlist.json)'],
            ['시장 구분 K · Q', '키움 ka10099(코스피 · 코스닥 종목 목록)', '서버가 받아 둔 종목 목록 파일에서 찾습니다(증권사 호출 없음)', 'stock-directory.json'],
            ['체결강도 · 오늘 가격 선', '키움 ka10095(등록 종목 장중 매분) · ka10046(마감 뒤 확정)', '[조회] 장중 값은 그날 파일, 마감 뒤 확정 파일. 가격 선은 체결강도 파일에 함께 저장된 분마다의 현재가입니다', 'kiwoom-strength-live (오늘) · kiwoom-strength (확정)'],
            ['프로그램 · 외국인 · 기관', '한투 H0UNPGM0(프로그램 실시간) · HHPTJ04160200(외국인 · 기관)\nLS t1637(새 등록 때 프로그램 빈 분 1번)\n개인은 제공되지 않습니다', '[실시간-한투] · [정기-한투종목]\n새로 등록하면 가장 최근 거래일의 프로그램 분을 LS에서 한 번 채웁니다', 'kis-supply'],
            ['지난날 가격 캔들', '키움 ka10080(분)', '[조회] 마감 뒤 저장된 확정 1분봉 캔들(새벽에 생김)', 'kiwoom-minute'],
            ['이동평균선 재료', '키움 ka10081(일)', '저장된 일봉만 읽습니다', 'kiwoom-daily'],
            ['장 열림 · 개장 지연', '한투 CTCA0903R(휴장일 조회)', '서버가 갱신한 달력', 'trading-session (calendar.json)']
        ]]]
    };
    const reading = {
        title: '화면 보는 법',
        head: ['항목', '내용'],
        sections: [[null, [
            ['순위 종목 · 등록 종목', '순위 종목은 거래대금 순위와 조회 순위에 있는 종목, 등록 종목은 종목수급에 등록한 종목입니다. 순위에만 있는 종목은 수급과 캔들 저장이 없고, 다른 카드에서 본 적이 있는 종목만 체결강도와 가격 선이 일부 있습니다.'],
            ['가격', '오늘은 분마다의 현재가 선, 지난날은 캔들입니다. 장중 값은 매분 50초 무렵에 받은 현재가라 그 분의 종가와 다를 수 있습니다. 시가 · 고가 · 저가는 없습니다. 오른쪽에는 최고 · 최저 · 현재가가 전일 종가 대비 %로 적힙니다(전일 종가는 직전 거래일 15:30 공식 종가이며, 그 날 분봉이 저장돼 있지 않으면 생략).'],
            ['체결강도', '100 이상은 빨강, 100 미만은 파랑입니다. "체결강도 축"을 고르면 모든 종목이 같은 세로축을 쓰고 넘는 부분은 그리지 않습니다. 자동은 종목마다 값이 다 보이게 맞춥니다.'],
            ['프로그램 · 외국인 · 기관', '한투 분봉 수급이며 개인은 없습니다. 프로그램은 08:00부터, 외국인은 09:30부터, 기관은 10:00부터 보이고 외국인 · 기관은 하루 몇 번만 바뀌는 추정치입니다. 수급 단위는 수량(주) 또는 금액(원)입니다.'],
            ['더 불러오기', '지난날을 하루씩 더 이어 붙입니다. 오늘 선과 지난날 캔들이 한 시간축에 이어집니다.'],
            ['테마 드롭다운', '고른 단어가 그 종목의 테마 맨 앞으로 옮겨지고(나머지는 지우지 않음) 대표 테마는 맨 앞 단어입니다. 대표 테마가 같은 종목끼리 한 묶음이 됩니다.'],
            ['시장경보', '사이드카 · 서킷브레이커 같은 시장경보가 켜지면 창 배경이 깜박이고 모니터에 팝업이 뜹니다. 깜박이는 동안 아무 곳이나 누르면 확인되며, 그 누름은 원래 동작을 하지 않습니다.']
        ]]]
    };
    const trend = {
        title: '추세 필터와 점의 규칙',
        note: [
            '추세를 "동반 상승" 또는 "동반 하락"으로 켜면, 체결강도와 프로그램이 같은 방향으로 움직이는 종목만 보이고 두 선에 조건을 만족한 시점마다 검은 점(흰 테두리)이 찍힙니다. 체결강도 범위는 전체로 잠깁니다.'
        ],
        head: ['항목', '내용'],
        sections: [[null, [
            ['두 선 모두', '종목이 보이려면 체결강도와 프로그램이 같은 시각에 둘 다 조건을 만족해야 합니다. 다만 점은 각 선이 자기 조건을 만족한 시점마다 따로 찍히므로, 한쪽 선에만 점이 있는 시점도 있습니다.'],
            ['방식 B (기울기, 처음 값)', '지금 봉과 "측정 길이"(처음 20)분 앞의 봉을 이은 선의 각도가 설정한 각도(체결강도 · 프로그램 따로, 0°면 조금이라도 오르면) 이상이면 한 번 통과로 칩니다. 하락은 반대로 −각도 이하입니다.'],
            ['각도의 세로 1칸', '가로 1칸은 1분, 세로 1칸은 "그 종목 그 선의 평소 1분 변화 크기"입니다. 서버가 지난 6거래일 + 보는 날 지금까지의 연달은 1분 변화량(절댓값)의 중앙값으로 계산합니다(중앙값이 0이면 평균, 20개 미만이면 판정하지 않음). 45°는 구간 내내 평소 크기만큼 한 방향으로 움직였다는 뜻이며 화면에 보이는 각도와는 다릅니다.'],
            ['방식 C (값 범위 대비, 2026-12-13)', 'B와 같게 "측정 길이" 앞의 봉과 이은 선을 보되, 기울기를 각도가 아니라 분당 %로 잽니다. 분당 평균 변화 ÷ 그 선이 놓인 세로축의 값 범위(축 높이) × 100입니다. 기준(%)은 체결강도 · 프로그램 따로이고, 굵은 값(체결강도 0.25 · 프로그램 0.4)이 처음 값입니다.\n축 높이: 체결강도는 그날 값과 100을 담은 범위, 프로그램은 그날 프로그램 · 외국인 · 기관과 0을 담은 범위(수량)입니다. 기관 · 외국인이 크게 움직인 날은 프로그램이 같은 축 안에서 납작해 보이는데, 그 효과를 그대로 반영합니다.\n창 크기 · 높이 · 열 수 · 축 선택과 무관합니다(값 범위로 재므로 눈에 보이는 가로세로 비율은 반영하지 않습니다).\n지난날과 마감 뒤에는 그날의 마감 축을 씁니다. 장중 오늘은 축이 아직 자라는 중이라, 지난날에서 읽은 "그 시각까지 축이 마감 축의 몇 %였나(g)"로 마감 축을 추정해 섞습니다(지난 폭이 있으면 현재 + (1 − g) × 지난 폭, 없으면 현재 ÷ g, g는 0.2 아래로 내리지 않음). 장중에 축이 자라면 이미 찍힌 점이 사라질 수 있고, 눈에 보이는 선도 그만큼 납작해집니다.\n세로 1칸이 필요 없어 지난날 자료가 짧은 종목도 판정합니다.'],
            ['방식 A (이평)', '현재값이 이동평균 위이고 이평이 1분 전보다 같거나 높으면 상승 1분으로 칩니다(하락은 반대). 이평은 값이 3개 이상 있어야 합니다.'],
            ['x번 중 y회', '마지막 값의 시각에서 "시작 간격" 분씩 거슬러 x번을 확인하고, 그 가운데 y번 이상 통과하면 인정합니다(처음 3번 중 2회). 확인 시각은 시계 기준이고 그 시각 값이 비었으면 앞의 가장 가까운 값을 씁니다.'],
            ['점이 찍히는 곳', '인정된 시점마다, 맞은 봉을 시간순으로 놓고 y번째 봉(2회 조건이면 두 번째) 하나에만 점을 찍습니다. 지난 시점에 인정됐던 점도 모두 남고, 더 불러온 지난날에도 찍힙니다. 선마다 따로 찍힙니다.'],
            ['달력 · 더 불러오기', '오늘(직전 장) 하루만 볼 때는 가장 최근 값이 조건을 만족한 종목만 보입니다(장중에는 지금 만족하는 종목만). 달력으로 고른 날이나 더 불러온 지난날을 볼 때는 그 날들 중 하루라도 두 선이 같은 시각에 함께 조건을 만족한 시점이 있던 종목만 보이고, 그 시점마다 점이 찍힙니다. 고른 날은 저장하지 않아 창을 다시 열면 오늘로 돌아옵니다. 추세가 "전체"이면 걸러지지 않고 점도 없습니다.'],
            ['장중 제외', '오늘 마지막 값이 10분 넘게 묵은 종목은 장중에 추세에서 제외됩니다.']
        ]]]
    };
    const limits = {
        title: '알려진 한계 (2026-12-13)',
        head: ['항목', '내용'],
        sections: [[null, [
            ['점은 "그 봉까지"의 기울기', '점은 그 봉까지의 측정 길이(20분) 동안 올랐다는 뜻입니다. 그 뒤의 움직임은 보지 않아서, 봉우리를 지나 꺾이기 시작한 뒤 최대 약 20분 동안도 점이 찍힐 수 있습니다.'],
            ['한 방향으로 쌓이는 선 (A · B)', '프로그램처럼 누적되는 선은 매분 조금씩만 올라도 "평소 1분 변화"와 비슷해서 20분 기울기가 크게 나옵니다. 화면에서 거의 수평으로 보여도 통과할 수 있습니다(오라클 5거래일 자료에서, 20분 변화가 그날 선 폭의 4% 미만인 구간의 약 20%가 25°를 통과). 체결강도도 같은 경향이 있습니다.'],
            ['종목마다 다른 각도 (A · B)', '세로 1칸이 종목 · 선마다 달라서 같은 각도가 종목에 따라 다른 움직임을 뜻합니다. 방식 C는 값 범위 대비 %라 종목 사이 비교가 더 낫습니다(오라클 5거래일 자료로 정한 처음 값이며 며칠 지켜보며 조정해야 합니다).'],
            ['방식 C의 장중 추정', '오늘 마감 축을 추정하므로 프로그램은 장중 판정이 마감 뒤와 일부 다를 수 있습니다(5거래일 자료에서 장중에 통과한 시점의 약 75%가 마감 때도 통과). 체결강도는 거의 같습니다(약 99%).'],
            ['자료가 짧을 때', '지난날 자료가 적은 종목은 세로 1칸이 오늘 값에 더 크게 좌우되고, 20개 미만이면 판정에서 빠집니다.']
        ]]]
    };

    function initialize() {
        const heading = document.querySelector('header .row h1');
        if (!heading || document.getElementById('multiTrackingGuide')) return;
        const icon = document.createElement('button');
        icon.type = 'button'; icon.className = 'mt-info-button'; icon.textContent = 'i';
        icon.setAttribute('aria-label', '멀티 트래킹 안내'); icon.setAttribute('aria-haspopup', 'dialog'); icon.setAttribute('aria-controls', 'multiTrackingGuide');
        heading.after(icon);
        const dialog = document.createElement('dialog'); dialog.id = 'multiTrackingGuide'; dialog.className = 'data-collection-dialog';
        dialog.setAttribute('aria-labelledby', 'multiTrackingGuideTitle');
        const close = document.createElement('button'); close.type = 'button'; close.className = 'mt-guide-close'; close.textContent = '닫기';
        close.addEventListener('click', () => dialog.close()); dialog.append(close);
        const title = document.createElement('h2'); title.id = 'multiTrackingGuideTitle'; title.textContent = '멀티 트래킹 안내'; dialog.append(title);
        for (const spec of [sources, reading, trend, limits]) guide.build(dialog, spec);
        // 맨 아래에도 닫기(2026-12-19): 긴 안내를 끝까지 읽고 위로 올라가지 않아도 닫을 수 있다
        { const foot = document.createElement('div'); foot.style.cssText = 'display:flow-root;margin-top:14px'; const last = close.cloneNode(true); last.addEventListener('click', () => dialog.close()); foot.append(last); dialog.append(foot); }
        document.body.append(dialog);
        icon.addEventListener('click', () => dialog.showModal());
        dialog.addEventListener('click', event => {
            if (event.target !== dialog) return;
            const r = dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true }); else initialize();
})();
