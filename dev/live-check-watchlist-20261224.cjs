'use strict';
// 예약 확인(2026-12-23 등록, 증권사 호출·토큰 없음): 오라클 서버 기록(~/market-through/logs/server_debug.<날짜>.log)을 읽기만 해
// 전고 돌파 카드(/api/watchlist_rank)가 장중에 제대로 도는지 모은다: 조회 횟수, 판정·통과 종목 수, 일봉(ka10081) 키움 호출 수·저장 파일 응답 수, 대기 종목, 실패.
// 사용: node dev/live-check-watchlist-20261224.cjs --label 1030   → outputs/scheduled/live-check-watchlist-20261224-<label>.json · .log
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const label = arg('label', 'now'), day = arg('day', '2026-12-24');
const outBase = path.join(root, 'outputs', 'scheduled', `live-check-watchlist-${day.replaceAll('-', '')}-${label}`);
const remote = `
cd ~/market-through/logs || exit 1
F=server_debug.${day}.log
echo "[시각] $(TZ=Asia/Seoul date '+%F %T') KST"
echo "[pm2] $(pm2 jlist 2>/dev/null | python3 -c "import sys,json;d=[p for p in json.load(sys.stdin) if p['name']=='market-through'][0];print(d['pm2_env']['status'],'재시작',d['pm2_env']['restart_time'],'가동(초)',int((__import__('time').time()*1000-d['pm2_env']['pm_uptime'])/1000))" 2>/dev/null)"
echo "[git] $(cd ~/market-through && git log -1 --format='%h %s' | cut -c1-80)"
echo "== 관심종목 조회 횟수(전체)"
grep -c "\\[관심종목\\] 그룹" $F 2>/dev/null
echo "== 처음 3건 · 마지막 5건 (UTC 시각 = 한국 시각 - 9시간)"
grep -h "\\[관심종목\\] 그룹" $F 2>/dev/null | head -3 | cut -c1-260
echo "..."
grep -h "\\[관심종목\\] 그룹" $F 2>/dev/null | tail -5 | cut -c1-260
echo "== 일봉 키움 호출 합계 / 저장 응답 합계 / 대기가 남은 조회 수"
grep -h "\\[관심종목\\] 그룹" $F 2>/dev/null | sed -E 's/.*일봉 키움 ([0-9]+) · 저장 ([0-9]+) · 대기 ([0-9]+).*/\\1 \\2 \\3/' | awk '{a+=$1;b+=$2;if($3>0)w++} END{print "키움",a+0,"저장",b+0,"대기있는조회",w+0}'
echo "== 일봉(ka10081) 조회 실패"
grep -h "관심종목 일봉(ka10081) 조회 실패" $F 2>/dev/null | sed -E 's/.*실패 [0-9A-Za-z_]+: //' | sort | uniq -c | sort -rn | head
echo "== 관심종목 조회 오류(ka01301 등)"
grep -h "❌ ka01301 에러" $F 2>/dev/null | tail -5 | cut -c1-240
echo "== ka10095 일괄 조회 실패"
grep -h "ka10095 일괄 조회 실패" $F 2>/dev/null | tail -5 | cut -c1-240
echo "== 키움 관문 마지막 통계(main)"
grep -h "키움 관문\\] main" $F 2>/dev/null | tail -1 | cut -c1-600
`;
const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', 'ubuntu@134.185.111.202', remote], { encoding: 'utf8', timeout: 120000 });
const text = (result.stdout || '') + (result.stderr ? '\n[stderr] ' + result.stderr : '') + (result.error ? '\n[error] ' + result.error.message : '');
fs.mkdirSync(path.dirname(outBase), { recursive: true });
fs.writeFileSync(outBase + '.log', text, 'utf8');
fs.writeFileSync(outBase + '.json', JSON.stringify({ label, day, status: result.status, checkedAt: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' '), text }, null, 2), 'utf8');
console.log(text);
