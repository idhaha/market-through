// 무거운 차트 과거 조회가 전고 돌파 표 갱신을 가로막지 않게 하는 길 나누기(2026-12-30).
// 사이트가 HTTP/1.1이라 브라우저는 한 주소에 6건까지만 동시에 보낸다. 쏠림율 · 선물 수급 · 종목 수급 카드가 날짜마다 요청을 수십 건 내면
// 6칸을 모두 차지해 3초마다 도는 전고 돌파 갱신(/api/breakout-view)이 줄 뒤로 밀려 최대 6초 늦게 그려졌다.
// 그래서 과거 차트 조회(아래 HEAVY)만 우선순위를 낮추고 동시에 4건까지만 보낸다. 나머지 요청(표 · 주문 · 설정 …)은 그대로 통과한다.
// 서버 호출 횟수는 바뀌지 않는다(같은 요청이 조금 천천히 나갈 뿐).
(() => {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function' || window.fetch.__lanes) return;
    const HEAVY = /^\/api\/(supply\/candles|kis-supply\/chart|ls-stock-futures\/(candles|chart)|ls-concentration-chart|concentration-chart|strength\/chart|ls-turnover\/chart|turnover\/chart|kiwoom-market-supply\/chart|ls-futures-test\/(candles|chart)|adr\/candles|risk\/(breadth|sentiment|volatility)|day-ma|chart-reference)(\/|$)/;
    const LIMIT = 4;
    const original = window.fetch.bind(window);
    let running = 0;
    const waiting = [];
    const pathOf = input => {
        try { return new URL(typeof input === 'string' ? input : input && input.url ? input.url : String(input), location.href).pathname; } catch (_) { return ''; }
    };
    const release = () => { running--; pump(); };
    function pump() {
        while (running < LIMIT && waiting.length) {
            const job = waiting.shift();
            if (job.done) continue;
            running++;
            job.start();
        }
    }
    function lane(input, init) {
        return new Promise((resolve, reject) => {
            const signal = init && init.signal;
            if (signal && signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
            const job = { done: false };
            const onAbort = () => { if (job.done) return; job.done = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            job.start = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                job.done = true;
                const next = Object.assign({ priority: 'low' }, init || {});
                original(input, next).then(resolve, reject).finally(release);
            };
            waiting.push(job);
            pump();
        });
    }
    const wrapped = function (input, init) {
        return HEAVY.test(pathOf(input)) ? lane(input, init) : original(input, init);
    };
    wrapped.__lanes = true;
    wrapped.__stats = () => ({ running, waiting: waiting.filter(job => !job.done).length });
    window.fetch = wrapped;
})();
