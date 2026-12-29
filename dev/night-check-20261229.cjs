'use strict';
// 예약 확인(2026-12-29 등록, 증권사 호출 없음): 오라클 서버 기록과 저장 파일을 읽기만 해 오늘 밤 20:05 이후의 수집이 서로 겹치지 않고
// 거래대금 최고값 수집이 등록 종목 수집(체결강도 · 쏠림율 분봉 · 일봉)에 양보했는지, 12/29 값이 채워졌는지 모은다.
// 사용: node dev/night-check-20261229.cjs --label 2045   → outputs/scheduled/night-check-20261229-<label>.log · .json
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const label = arg('label', 'now'), day = arg('day', '2026-12-29');
const outBase = path.join(root, 'outputs', 'scheduled', `night-check-${day.replaceAll('-', '')}-${label}`);
const remote = `
cd ~/market-through || exit 1
L=logs/server_debug.${day}.log
echo "[시각] $(TZ=Asia/Seoul date '+%F %T') KST · git $(git log -1 --format='%h')"
echo "== 20:00 KST 이후(11:00Z~) 수집 줄(시간순)"
awk -v from="[${day}T11:00" '$1 >= from' $L | grep -E "\\[체결강도 수집\\]|\\[쏠림율 분봉 수집\\]|\\[일봉 수집\\]|\\[거래대금 최고값 수집\\]|\\[분 기록 이어 받기\\]|등록 종목 수집\\(" | cut -c1-200 | head -80
echo "== 체결강도 수집(20:05~) 시작 · 끝 시각"
awk -v from="[${day}T11:00" '$1 >= from' $L | grep -E "체결강도" | sed -n '1p;$p' | cut -c1-200
echo "== 키움 429(한도 초과) api별: 20:00 KST 이후 관문 요약 마지막 줄"
awk -v from="[${day}T11:00" '$1 >= from' $L | grep "키움 관문\\] main 앱키 · 보냄" | tail -1 | cut -c1-500
echo "== 오류 · 경고(20:00 KST 이후, 종류별)"
awk -v from="[${day}T11:00" '$1 >= from' $L | grep -E "Warning|실패|오류" | sed -E 's/^\\[[^]]*\\] //' | cut -c1-70 | sort | uniq -c | sort -rn | head -12
echo "== 거래대금 최고값 파일"
python3 - <<'PY'
import json,os,datetime
f="data/watchlist-minutes/amount-max.json"
d=json.load(open(f))
days=sorted(d["days"])
today="${day}".replace("-","")
print("수정 시각(UTC):",datetime.datetime.utcfromtimestamp(os.path.getmtime(f)).strftime("%F %T"))
print("종목(members):",len(d["members"]),"· 저장된 날:",len(days),"· 가장 새 날:",days[-1] if days else "-")
print(today,"채워진 종목:",len(d["days"].get(today,{})),"/ 오늘 표에서 본 종목:",len([c for c,v in d["members"].items() if v==today]))
bad=[c for c,v in d["days"].get(today,{}).items() if not v or v[0]<=0]
print("값이 0인 종목:",len(bad))
PY
`;
const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', 'ubuntu@134.185.111.202', remote], { encoding: 'utf8', timeout: 120000 });
const text = (result.stdout || '') + (result.stderr ? '\n[stderr] ' + result.stderr : '') + (result.error ? '\n[error] ' + result.error.message : '');
fs.mkdirSync(path.dirname(outBase), { recursive: true });
fs.writeFileSync(outBase + '.log', text);
fs.writeFileSync(outBase + '.json', JSON.stringify({ label, day, at: new Date().toISOString(), status: result.status, bytes: text.length }, null, 2));
console.log(text.slice(0, 3000));
