# Server Runbook: Oracle Cloud 운영 절차

**Created**: 2026-10-04 | **Applies to**: constitution.md v1.1.0 "Server Resource Constraints"

> 이 문서에는 비밀 정보(API 키, 토큰, IP, 인스턴스 식별자)를 적지 않는다. 서버 경로는 `~/market-through` 기준이다.
> "확인됨"은 서버에서 직접 확인한 항목이고, "확인 필요"는 아직 서버에서 검증하지 않은 항목이다.

## 1. 서버 개요

| 항목 | 값 | 상태 |
|---|---|---|
| 서버 | Oracle Cloud Free Tier, RAM 약 956MB | 확인됨(2026-10-04) |
| 디스크 | 약 45GB(사용 약 21%) | 확인됨(2026-10-04) |
| 웹서버 | nginx(HTTPS, 리버스 프록시), 부팅 시 자동 시작 | 배포 스크립트가 `systemctl enable nginx` 수행 |
| 앱 프로세스 | PM2, 앱 이름 `market-through`, fork 모드 | 확인됨(2026-10-04, 메모리 약 96MB) |
| 로그 관리 | pm2-logrotate | 확인됨(아래 3.2) |
| 스왑 | 2GB `/swapfile`, swappiness 10 | 확인됨(2026-10-04) |

## 2. 상태 점검 체크리스트

| 항목 | 상태 |
|---|---|
| `server.js`의 `MAX_BROWSERS`가 1로 배포되어 있음 (`grep -n "MAX_BROWSERS =" server.js`) | 확인됨(2026-10-04, 1834행) |
| 재부팅 후 PM2가 앱을 자동 시작함 (`pm2 startup` 등록 + `pm2 save`) | 확인됨(2026-10-04 재부팅 후 `market-through` online, 재시작 횟수 0) |
| `--max-memory-restart 350M` 적용 | 적용됨(2026-10-04, `pm2 restart market-through --max-memory-restart 350M` 후 `pm2 save`) |
| 재부팅 후 스왑이 자동으로 켜짐 | 확인됨(2026-10-04 재부팅 후 Swap total 2047MB) |
| pm2-logrotate 모듈의 메모리 증가 추이 | 관찰 필요(아래 3.2 참고) |

## 3. 설정 절차

### 3.1 스왑 2GB 추가 (완료, 새 서버 구성 시 참고)

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
sudo sysctl vm.swappiness=10
echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf
free -m
```

스왑은 같은 디스크를 쓰며 이 볼륨은 읽기 속도 제한이 있으므로, 스왑 사용량이 계속 커지면 메모리 사용을 줄여야 한다는 신호로 본다.

### 3.2 PM2 로그 순환 (완료)

2026-10-16 사용자가 Oracle에서 실행한 `pm2 conf pm2-logrotate`, `pm2 status`, `du -sh ~/.pm2/logs` 출력으로 확인했다. 앱 `market-through`와 모듈 `pm2-logrotate`가 모두 online이었다.

- 경로: `/home/ubuntu/.pm2/logs/market-through-out.log`(표준 출력), `market-through-error.log`(오류 출력). 모듈 자체 로그도 PM2 로그 폴더에 포함될 수 있다.
- `max_size=10M`: 각 로그 파일이 약 10MB를 넘으면 순환한다. `workerInterval=30`이므로 30초마다 크기를 확인하며, 순간적으로 기준 크기를 넘을 수 있다.
- `rotateInterval=0 0 * * *`: 크기가 작아도 매일 자정에 순환한다. PM2 모듈이 사용하는 서버 시간대 기준이며, 앱 일자별 로그의 한국 시간 기준과는 구분한다.
- `compress=true`: 순환된 과거 로그를 압축한다.
- `retain=5`: 출력·오류 등 각 로그 파일별로 순환된 과거 파일을 최대 5개 보관한다. 6개가 되면 가장 오래된 파일부터 삭제한다. 현재 기록 중인 파일은 이 과거 5개와 별도다.
- `dateFormat=YYYY-MM-DD_HH-mm-ss`: 순환 파일 이름에 날짜·시각을 붙인다.
- `rotateModule=true`: PM2 모듈 로그도 순환 대상으로 포함한다.

예를 들어 `market-through-out.log`에 계속 기록하다가 크기 기준에 걸리거나 자정이 되면, 기존 내용을 날짜가 붙은 압축 파일로 보관하고 현재 파일을 비워 다시 기록한다. 보통 현재 파일 1개와 과거 압축 파일 최대 5개가 남는다. 이 규칙은 `market-through-error.log`에도 따로 적용된다.

**과거 파일 5개는 5일치가 아니다.** 로그가 많으면 하루에도 여러 번 순환하므로 보관 기간은 더 짧아질 수 있다. 또한 **전체 폴더 용량의 고정 상한은 없다.** 당시 관측된 `52M`은 현재 사용량이며 최대 52MB 보관 설정이 아니다. 여러 로그 종류, 압축률, 크기 검사 사이에 증가한 양에 따라 전체 용량이 달라진다. 관리 대상 로그는 오래된 순환 파일이 삭제되지만, 별도로 남긴 파일까지 이 정책이 정리한다는 의미는 아니다.

현재 설정 확인:

```bash
pm2 conf pm2-logrotate
pm2 status
du -sh ~/.pm2/logs
ls -lh ~/.pm2/logs
```

설정을 다시 구성할 때의 값:

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 5
pm2 set pm2-logrotate:compress true
pm2 set pm2-logrotate:dateFormat YYYY-MM-DD_HH-mm-ss
pm2 set pm2-logrotate:workerInterval 30
pm2 set pm2-logrotate:rotateInterval '0 0 * * *'
pm2 set pm2-logrotate:rotateModule true
```

당시 앱 메모리는 115.4MB, 순환 모듈은 21.0MB로 표시됐다. 이는 해당 시점의 관측값이며 고정 사용량이나 제한값이 아니다.

참고: pm2-logrotate 모듈 자체가 메모리를 사용하며 관측값이 30.7MB → 47.7MB → 56.5MB → 70.7MB로 올라갔다(2026-10-04, 재부팅·앱 재시작 직후 포함). 앱(Node 약 55~100MB)보다 커질 수 있으므로 계속 증가하면(예: 100MB 이상) 모듈을 제거하고 서버 기본 logrotate로 대체하는 것을 검토한다.

애플리케이션 로그는 `retained-logs.js`에서 한국 시간 기준 일자별 파일(`logs/server_debug.YYYY-MM-DD.log`, `logs/puppeteer_debug.YYYY-MM-DD.log`)에 기록한다. 오늘·어제 파일만 보관하고, 서버 시작 시와 한국 시간 자정에 이틀 전 이하 파일을 삭제한다. 자정 타이머가 늦게 실행되어도 날짜 변경 후 첫 기록 시 다시 정리한다. 새 기록에는 UTC ISO 시각을 붙인다. 프로젝트 바로 아래 `logs` 폴더는 서버 시작 시 자동 생성한다. 기존 `dev/output` 또는 `dev_tools/logs`의 로그는 자동 이동·삭제하지 않으며, 새 버전 배포 후 서버를 재시작하면 더 이상 기록하지 않는다. 필요 없으면 재시작 후 수동 삭제할 수 있다. PM2 출력 로그의 순환 설정과는 별개다. `update-market_2.sh` 자체에는 로그 삭제나 순환 설정 명령이 없다. 앱 로그 정리는 서버 코드가, PM2 출력 로그 순환은 실행 중인 `pm2-logrotate` 모듈이 각각 수행한다.

### 3.3 재부팅 후 자동 시작 (등록 및 재부팅 동작 확인 완료)

```bash
pm2 startup        # 출력되는 sudo ... 명령을 복사해 그대로 실행
pm2 save
systemctl is-enabled pm2-ubuntu   # enabled 이면 등록된 것
```

메모리 이상 증가 시 PM2가 앱을 자동 재시작하도록 `--max-memory-restart 350M`을 적용했다(`pm2 restart market-through --max-memory-restart 350M` 후 `pm2 save`). Node 정상 사용량은 약 55~100MB이다.

## 4. 배포 절차

배포는 서버에서 배포 스크립트(`update-market_2.sh`)로 수행한다. 스크립트가 하는 일: nginx 확인, `git fetch` + `git reset --hard origin/br_oracle`, `npm ci`, `pm2 reload`(없으면 `pm2 start`), `pm2 save`, 상태 출력.

주의:
- `git reset --hard`는 서버에서 직접 수정한 코드를 지운다. 서버에서 코드를 고치지 않는다.
- 런타임 데이터 파일(`user_settings_autosaved.json`, `authorized_emails.json`, `user_settings.memo-backup.json`, `data/fred-cache/`(2026-11-08부터 `data/macro-series/`로 이관), `.env`)은 Git에서 추적되지 않는다(2026-10-04 `git ls-files`로 확인). 새 데이터 파일이 생기면 `.gitignore` 제외 여부를 먼저 확인한다.
- `npm ci`는 `node_modules`를 지우고 다시 설치하므로 메모리·디스크 부담이 크다. 의존성(`package-lock.json`)이 바뀌지 않았다면 건너뛰는 것을 권장한다.
- 배포 직후 `free -m`, `pm2 status`로 메모리와 상태를 확인하고, TE 차트 탭이 하나씩 차례로 로딩되는지 본다.

## 5. 장애 대응: 504 Gateway Time-out / 서버가 매우 느림

1. SSH 명령이 안 먹으면 OCI 웹 콘솔에서 인스턴스를 재부팅한다(Reboot, 안 되면 Force reboot). Terminate는 인스턴스를 삭제하므로 누르지 않는다.
2. 재부팅 직후 SSH로 접속해 부하를 먼저 끊는다.

```bash
sudo systemctl stop nginx
pm2 stop all
pkill -f chrome
rm -rf /tmp/puppeteer_dev_chrome_profile-*
```

3. 상태 확인

```bash
free -m
df -h /
ps aux --sort=-rss | head -8
du -sh ~/.pm2/logs
```

4. 직전 부팅의 메모리 부족(OOM) 기록 확인

```bash
sudo journalctl -k -b -1 | grep -c "invoked oom-killer"
sudo journalctl -k -b -1 2>/dev/null | grep -i -E "out of memory|oom|killed process" | tail
```

OOM 순간의 프로그램별 메모리 합계(MB, 프로세스 수):

```bash
sudo journalctl -k -b -1 | awk '/invoked oom-killer/{n++} n>=1 && $5=="kernel:" && $6=="[" && $7 ~ /^[0-9]+\]$/ {rss[n,$18]+=$11; cnt[n,$18]++} END{for(k in rss){split(k,a,SUBSEP); printf "%d %6.0f MB %-18s %3d\n", a[1], rss[k]*4/1024, a[2], cnt[k]}}' | sort -k1,1n -k2,2nr
```

5. 원인 해소 후 앱을 켜고(`pm2 start server.js --name market-through` 또는 `pm2 restart market-through`), 안정되면 마지막에 `sudo systemctl start nginx`를 실행한다.

## 6. 장애 기록

### 2026-10-03~04: 504 및 서버 정지

- 증상: 웹서비스 504, SSH 명령이 매우 느리다가 거의 멈춤. I/O 대기 90% 이상, 다수 프로세스 D 상태.
- 확인된 사실: 스왑이 없었고(RAM 약 1GB), 직전 부팅 기록에 OOM killer가 4번 발생. 각 시점에 chrome 프로세스 25~28개(약 600~670MB 합계, 공유 메모리 중복 포함)가 떠 있었고 Node는 약 79MB. 디스크 용량·오류는 정상(21% 사용).
- 추정: `chrome_crashpad`가 10개였던 점으로 보아 Chrome이 약 5개 동시에 실행 중이었던 것으로 보인다(Chrome 1회 실행당 crashpad 2개라는 가정, 확정 아님).
- 코드 원인(확인됨): TE 프록시에서 Chrome 슬롯이 가득 차면 최대 90초 대기 후 한도를 무시하고 Chrome을 추가로 실행했고, Chrome을 닫기 전에 슬롯을 먼저 반납했다. 화면은 TE 차트를 동시에 요청했고(`force=true`), 504 시 같은 요청을 재시도했다.
- 조치: 스왑 2GB 추가, `MAX_BROWSERS` 1로 축소, 한도 초과 시 실패 처리(대기 45초), 종료 후 슬롯 반납과 프로세스 강제 종료, 화면에서 TE 요청을 한 번에 1개씩 대기열 처리, FRED Python 동시 2개 제한, FRED 사용 시각의 디스크 저장을 최대 5분 간격으로 변경, pm2-logrotate 설정.
- 영향 없음으로 확인: Python(OOM 표에 없음), 디스크 용량·오류, 외부 SSH 공격(실패한 로그인 기록 3건).

## 7. 후속 과제 (Future work)

- TE 스크래핑 시 Chrome을 요청마다 새로 띄우지 않고 1개를 재사용(요청마다 탭만 생성, 일정 시간 미사용 시 종료)하는 방식 검토. 메모리 사용과 실행 시간을 측정한 뒤 결정한다.
- 서버 메모리 여유(`free -m`의 available, Swap 사용량)를 일정 기간 관찰해 Chrome 동시 수를 늘릴 수 있는지 판단한다.

개발 테스트 실행 파일은 `dev/tests/`, 테스트 결과물은 `dev/output/`에 둔다. 운영 로그는 이 폴더들과 분리해 프로젝트 바로 아래 `logs/`에만 기록한다. 기존 로그 파일은 사용자가 수동 정리하며 배포 코드에서 이동·삭제하지 않는다.

설정 파일명은 자동 저장 `user_settings_autosaved.json`, 수동 저장 `user_settings_manualsaved_YYYYMMDD_HHMMSS_mmm.json`으로 통일한다. 자동 저장은 기존처럼 단일 최신 파일을 덮어쓰며 시각별 파일을 새로 만들지 않는다. 서버 시작 시 기존 `autosaved_user_settings.json` 및 `manualsaved_user_settings_…json`/`autosaved_user_settings_…json`을 새 이름으로 바꾼다. 같은 새 이름의 파일이 이미 있으면 덮어쓰지 않고 양쪽을 유지한다. 구형 파일명과 `full_backup_…json`도 백업 목록·읽기·복원에서 지원한다. 현재 자동 저장 파일은 백업 삭제 대상에서 제외한다. 파일명 변경은 설정 내용이나 수정 시각을 변경하지 않는다.

## 8. HTTPS 및 무료 인증서 자동 갱신

2026-10-20 대화 내용을 반영했다. 서버 설정을 변경하거나 인증서를 새로 발급한 작업은 아니다. 요구사항과 검증 작업은 [인증·접근 명세](../../specs/008-google-account-access/spec.md#https-운영-확인-기록) 및 [작업 목록](../../specs/008-google-account-access/tasks.md#https-운영-확인-2026-10-20-반영)을 따른다.

### 확인된 상태

- 2026-10-19 외부 점검에서 운영 HTTPS 인증서 신뢰 검증과 HTTP 200 응답, HTTP → HTTPS 301 이동을 확인했다.
- 무료 Let's Encrypt 인증서이며 발급 기관은 `YR2`다. 당시 만료 시각은 한국 시간 2027-01-14 11:20:13이었다. 갱신으로 바뀔 수 있으므로 현재 만료일은 다시 조회한다.
- 사용자 제공 서버 출력에서 `certbot.timer`가 `certbot.service`를 실행하도록 예약되어 있었다. 최근 실행은 2026-10-19 04:00:28 UTC, 당시 다음 실행은 2026-10-19 21:20:28 UTC였다. 한국 시간은 각각 10월 19일 13:00:28, 10월 20일 06:20:28이다.
- 타이머 출력은 예약 증거다. 실제 서비스 성공 여부, 모의 갱신 성공 및 갱신 후 Nginx 적용까지 확인한 것은 아니다.

### 서버 점검

```bash
sudo certbot certificates
systemctl list-timers --all | grep -i certbot
sudo systemctl status certbot.timer --no-pager
sudo journalctl -u certbot.service --since '7 days ago' --no-pager
sudo certbot renew --dry-run
```

NEXT와 실제 설치된 유닛 이름을 확인한다. snap 설치일 경우 해당 타이머·서비스 이름으로 조회한다. 모의 갱신에서 모든 대상 인증서의 성공 문구를 확인하고, 실패하면 오류 원인을 해소한 뒤 다시 점검한다. 갱신 대상이 없어 종료한 서비스는 실제 갱신에 성공한 것과 구분한다.

자동 갱신 후 웹서버 적용은 Nginx installer 또는 deploy hook 등 실제 갱신 설정과 실행 로그로 확인한다. 이번 대화에는 해당 설정이나 모의 갱신 결과가 제공되지 않았다. 상세 판정 기준은 [수동 검증 절차](../../specs/008-google-account-access/quickstart.md#https-및-인증서-갱신-점검)를 참고한다. 개인키와 계정 자격 증명은 출력·공유하거나 저장소에 추가하지 않는다.

## 9. 수급 차트와 독립창 변경 적용

2026-10-21 최종 정책. 배포·서버 재시작·사용자 PC 설치는 사용자가 수행한다. 아래는 적용 절차이며 이번 문서 갱신에서 실행한 작업이 아니다.

- 서버 코드(server.js, supply-service.js, supply-store.js, rank-independent.js)는 배포 후 Node 프로세스를 재시작해야 반영된다. 기존 프로세스에서 브라우저만 새로고침하면 서버 코드는 바뀌지 않는다.
- public의 HTML·JS·CSS는 배포 후 메인 페이지 새로고침과 독립창 재실행으로 반영한다. 배포 파일과 참조 캐시 버전이 함께 반영되었는지 확인한다.
- desktop/IndependentWindow.cs의 창 크기·복구 동작 또는 허용 origin 변경은 새 설치 파일 빌드와 사용자 PC 덮어 설치가 필요하다. 제거 후 재설치는 필요 없다.
- 로컬 desktop/build.ps1 -Publish는 desktop/dist/MarketThroughSetup.exe를 만들고 public/downloads/MarketThroughSetup.exe에 복사한다. 원격 서버 배포나 PC 설치를 수행하는 명령이 아니다.

### 저장 용량과 백업

서버에서 다음 명령으로 파일시스템 여유 공간과 수급 파일 사용량을 확인한다.

```bash
df -h /
du -sh data/supply
```

헤더의 남은공간/전체공간은 서버 파일시스템 기준이며 RAM이나 별도 DB 할당량이 아니다. 가용 블록 기준으로 계산하고 페이지 조회 및 약 5분 간격으로 갱신한다. 과거에 사용자가 제시한 45G 전체·35G 여유 출력은 당시 상태이며 현재 용량으로 간주하지 않는다.

수집기는 단일 프로세스(PM2 instance 1개)로 실행한다. data/supply 전체를 백업 대상으로 포함한다. 일봉은 영구 저장하지 않고, 분봉은 당일 JSON에서 장 종료 후 날짜별 gzip으로 전환한다. 압축 검증 후에만 원본을 제거하며 오래된 압축 파일을 자동 삭제하지 않는다. 용량 정리 목적으로 이 폴더를 임의 삭제하면 분봉 이력은 API로 복구할 수 없다.

### 값이 없거나 갱신되지 않을 때

API의 실제 0, 누락 필드·빈 목록, 수집 시각이 오래된 값, 재시작하지 않은 구 프로세스를 구분한다. ka10060이 현재 거래일을 제공하는지와 각 주체의 관측 시각, 프로그램 원천 시각을 확인한다. 하루 중 한 번 갱신된 사실만으로 매분 원천이 갱신된다고 단정하지 않는다. 각 주체는 마지막 유효 관측값을 표시하므로 캔들의 마지막 시각과 수치 기준 시각이 다를 수 있다.

최종 원천은 개인·외국인·기관 ka10060, 프로그램 분봉 ka90008·일봉 ka90013이다. ka10063과 개인 고정 0 방식은 취소했다. 조회 결과와 테스트 범위는 [수급 차트](../SUPPLY_CHART.md), 설치·다중 모니터 수동 확인은 [독립창 안내](../../desktop/README.md)를 따른다.

### 수급 개장 게이트 적용 (2026-10-21)

평일 한국 시간 08:00~10:30(10:30분 포함)에 서버 전체에서 분당 최대 한 번 ka10080으로 삼성전자 통합시장 005930_AL의 1분봉을 확인한다. 현재 시각 이하의 오늘 날짜 체결시각과 양수 거래량이 있는 봉이 한 개라도 있으면 개장 확정 후 같은 수집 주기에 최대 5종목 수급 저장을 시작한다. 개장 미확인·0거래량·전일 봉·조회 오류는 수급 저장 없이 다음 분에 재확인한다. 10:30까지 미확인이면 그날 확인과 수집을 중단한다. 수능일 지연 개장도 같은 방식으로 처리한다. 개장 확정 후에는 확인 API를 중단하고 VI·서킷브레이커로 거래가 멈춰도 20:01까지 수급 수집을 유지한다. 20:02 이후 압축 정책은 유지한다. 확인 전 수급은 소급 생성하지 않는다.

market-day.json도 data/supply 백업에 포함한다. 당일 확정 파일이 있으면 10:30 이후 재시작해도 수집을 이어간다. 파일이 없거나 날짜가 다르면 10:30 이후에는 새 개장 확인을 하지 않으므로 당일 수집이 시작되지 않는다. 적용에는 사용자 서버 재시작이 필요하며 독립창 앱 재설치는 필요 없다.


## 10. 신고가·신저가 수집 전환과 확인

현재 정책은 [신고가·신저가](../BREADTH_CHART.md), 화면 정책은 [Rank 공통 차트](../RANK_CHART_POLICY.md)를 따른다.

- 서버 코드를 바꾼 뒤에는 실행 중인 기존 서버를 종료하고 재시작한다. `EADDRINUSE :::3000`이면 포트 점유 프로세스를 확인한다. 특정 과거 PID를 재사용해 종료하지 않는다.
- 서버 시작 시 기존 `data/volatility/new-highs-lows.json`을 `data/breadth/jusikbot-backup.json`으로 보존하고 `daily.json`으로 이관한다. 배포 시 운영 서버의 data 디렉터리를 새 빈 로컬 자료로 덮어쓰지 않는다.
- 일봉 최종 날짜·개수, `legacyThrough`·`integratedFrom`, 당일 분봉 JSON/gzip, `data/supply/market-day.json`을 확인한다. 날짜별 출처나 조건 필드는 추가하지 않는다.
- 당일 확인 기록 없이 10:30 이후 시작하면 수집하지 않는다. 전일 확정은 다음날 08:00 미만까지 복구하며, 확인 기록·응답 거래일·기한을 검사한다. 실패를 0개로 저장하지 않는다.
- 2026-10-21의 46/131 수동 집계는 사용자 승인에 따른 일회성 예외다. 이를 자동 실행하거나 다른 날에 재사용하지 않는다. 관측 이전 1분봉은 만들지 않는다.
- 실제 새벽 ka10016 목록 유지, 휴장일·지연 개장 운영 관측은 로컬 모의 테스트와 구분한다.


## 11. 독립창 연결 자동 복구 (2026-10-22)

야간에 정기 갱신을 중단하는 정책은 없다. PM2 프로세스가 online이어도 구버전 독립창 채널은 서버 재시작 시 소멸할 수 있었다. 현재는 인증된 메인창이 채널을 복구하고 최신 결과를 다시 전송하며 독립창도 재시도한다. 이번 변경 배포 후 서버를 재시작하고 메인 새로고침·기존 독립창 재실행으로 새 클라이언트를 한 번 로드한다. 이후 서버 재시작은 새 창 실행 없이 복구한다. 메인 로그인 상태를 요구하며 네이티브 재설치는 필요 없다. [상세 정책](../../desktop/README.md)을 따른다.


## 12. 금리/환율 시계열 저장과 아침 재조회 (2026-11-08)

- 대상: `/api/fred`, `/api/ecos`, `/api/trading-economics`(금리/환율 탭, 해외종목 탭의 시계열 차트). 구현은 `macro-series-cache.js`, 원천 호출은 `server.js`.
- 이전 문제: TE는 탭을 열 때마다 강제 새로고침으로 Chrome 수집(시리즈당 약 16~20초, 한 번에 1개)을 반복했고 캐시는 메모리에만 있어 재시작 때 사라졌다. ECOS는 저장 없이 매번 10년치를 조회했다. FRED는 디스크 저장은 있었지만 요청마다 Python으로 FRED를 다시 호출했다.
- 저장: `data/macro-series/<fred|ecos|te>/<해시>.json`(시리즈별), 새벽 실행 결과는 `data/macro-series/state.json`. 처음 시작할 때 `data/fred-cache/cache.json`의 FRED 자료를 한 번 가져온다.
- 응답 규칙:
  - 저장본이 없으면 전체 기간을 한 번 받아 저장하고 응답한다(첫 조회만 원천 시간이 걸림).
  - 저장본이 1시간 이내면 그대로 응답한다. 더 오래됐으면 FRED/ECOS는 최근분(저장된 최신일 30일 전부터)만 다시 받되 최대 8초만 기다리고, TE는 기다리지 않고 저장본으로 응답한 뒤 뒤에서 다시 수집한다.
  - 탭을 열 때는 강제 새로고침을 보내지 않는다. [조회]·[전체조회]는 강제 새로고침을 보내며, FRED/ECOS는 5분, TE는 30분 이내 저장본이면 그대로 쓴다.
  - 받은 범위의 시작일부터는 새 값으로 바꾸고 그 이전 저장본은 유지한다. 실패하거나 빈 응답이면 저장본을 그대로 쓴다.
- 아침 재조회: 매일 07:20 KST에 최근 30일 안에 쓴 모든 시리즈의 전체 기간을 차례로 다시 받아, 과거 값 수정(FRED 개정, ECOS 정정)과 삭제를 반영한다. 그 시각에 서버가 꺼져 있었으면 다음 시작 3분 뒤 한 번 실행한다. 1년 동안 쓰지 않은 시리즈는 이때 지운다. TE 수집도 이 시간에 Chrome으로 차례로 실행된다.
- 대기 상한(2026-11-08 추가): 어떤 요청도 45초 넘게 기다리지 않는다. Oracle nginx의 응답 대기 기본값 60초를 넘기면 화면에 `서버 타임아웃 (Proxy 504)`가 뜨기 때문이다. 첫 수집이 45초 안에 끝나지 않으면 `202 { pending: true }`로 답하고 수집은 뒤에서 계속해 저장한다. 화면은 15초마다 다시 묻는다(첫 대기 응답부터 최대 20분).
- 화면 순서(2026-11-08 추가): 탭을 열거나 [조회]를 누르면 먼저 저장본으로 모든 차트를 그린다. [조회]·[전체조회]는 그다음 차트 하나씩 최신 값을 확인해 성공한 차트만 다시 그리고, 실패하면 저장본 차트를 유지한다. 같은 탭 갱신이 겹치면 하나로 합친다.
- TE 수집과 Oracle CPU(2026-11-08): Oracle E2.1.Micro는 CPU가 약 1/8개라 TE 차트가 30초 안에 나타나지 않아 모든 수집이 `Waiting for selector .highcharts-container failed`로 실패했다(`logs/puppeteer_debug.*.log`). 차트 대기를 120초로 늘렸다. 광고 입찰·채팅·이미지·글꼴·동영상 요청은 막고, 기간 버튼 뒤에는 고정 대기 대신 자료 개수가 멈출 때까지 기다린다(최대 45초). 로컬에서 CPU를 1/25로 늦춘 조건에서 이전 코드는 같은 오류로 실패했고, 새 코드는 86초에 731개를 받았다.
- 브라우저 차트 캐시(`rank-chart-cache.js`)는 이 경로들을 저장하지 않으므로 `chart-revisions.js`의 `ROUTES`에 넣지 않는다. 응답은 `Cache-Control: no-store`.
- 확인: `pm2 logs`에서 `[MacroSeries] history refresh: N refreshed, M failed`. 검증 테스트는 `dev/tests/macro-series-cache.test.cjs`, `dev/tests/macro-series-client.test.cjs`.

## LS 수급 로컬/Oracle 차이 점검 (2026-10-27)

`.env`의 LS_APPKEY_73/LS_SECRETKEY_73와 분봉 파일은 Git으로 배포되지 않는다. Oracle에 LS 키가 별도로 설정되어 있어야 한다. PM2가 실제로 실행하는 체크아웃과 재시작 여부도 확인한다. 키·토큰을 채팅/로그에 붙여 넣지 않는다.

기존 LS 시장수급 검증 파일(data/ls-market-supply/validation.json)도 Git 제외 대상이었다. 이제 서버는 공개된 단위·시장 검증값 ls-market-validation.js를 기본값으로 전달하므로 별도 파일이 없는 배포에서도 검증 완료한 현물 UBT/UPM을 표시한다. 사용자 로컬 검증 파일의 항목은 기본값을 덮어쓸 수 있다(null 포함). 미검증 선물 BMT를 자동 활성화하지 않는다. 이 수정은 시장 분봉 표시 조건만 해결하며 키·인증·서버 시작 전 미수집 자료를 보완하지 않는다.

서버 프로젝트 디렉터리에서 `node scripts/check-ls-runtime.cjs`를 실행하면 코드 버전, 필요한 파일 존재, 키 설정 여부, 현물 검증 설정, LS 일봉 라우트의 원천을 점검한다. `--probe`를 붙이면 공식 LS 토큰 발급의 성공 여부·오류 코드만 추가한다. 키 값·토큰·임의의 업스트림 오류 텍스트는 출력하지 않는다. 기본 실행은 외부 요청을 하지 않는다. 스크립트 자체가 운영 프로세스의 메모리에 설정이 반영됐다는 증거는 아니므로 실행 중 앱의 배포 버전/재시작과 함께 확인한다.

2026-10-27 LS 시장 분봉 표시 복구: Oracle에 LS 키와 원본 저장은 있었으나 data/ls-market-supply/validation.json 및 공개 기본 설정 모듈이 없었다. 검증된 현물 UBT:U001/U301(x100 백만원), UPM:U0/U1(x1 백만원) 설정만 새 validation.json에 추가했다. 기존 설정 덮어쓰기·선물 설정 추가·서버 재시작·코드 배포는 하지 않았다. 실행 중 제공자와 같은 store 변환으로 기존 원본 118분의 개인/외국인/기관/프로그램 값이 변환됨을 확인했다. 화면의 다음 조회 확인은 별도다.

## 13. 로컬 PC의 증권사 호출 끔 (2026-11-21)

로컬 PC와 오라클은 같은 증권사 앱키를 쓴다. 키움 호출 한도는 앱키 × API별로 세므로(2026-11-21 시험: 한 키 20건 동시 → 10건 거절, 두 키에 10건씩 → 거의 모두 성공), 로컬 호출이 운영 중인 오라클의 한도를 깎는다. 그래서 로컬은 기본으로 증권사 호출을 모두 막는다(`broker-calls.js`).

- `BROKER_CALLS`가 없으면 Windows(로컬)는 `off`, 그 밖(오라클)은 `on`. 서버 시작 때 server_debug에 `[증권사 호출] …` 한 줄을 남긴다.
- `off`: 키움 · LS · 한투 · NH의 REST · 웹소켓 · 토큰 발급을 모두 막고, 정기 수집도 시작하지 않는다. 막힌 호출은 밖으로 나가지 않고 바로 오류("이 서버에서는 증권사 호출이 꺼져 있습니다")로 끝나며, 같은 호출은 로그에 한 번만 적는다.
- 시험할 때: 필요한 것만 적어 켠다. 예) `BROKER_CALLS=kiwoom:ka10001,kiwoom:ka10080` 또는 `BROKER_CALLS=ls`(증권사 전체). 토큰 발급은 그 증권사에 허용이 하나라도 있으면 되고, 웹소켓은 증권사 전체(또는 `증권사:websocket`)일 때만 된다. 일부 허용일 때도 정기 수집은 시작하지 않는다. 시험이 끝나면 지우거나 `off`로 되돌리고 서버를 다시 띄운다.
- `on`: 모두 허용하고 정기 수집을 시작한다(오라클 기본값).
- 막는 곳은 Node의 `http.request` · `https.request`(axios · ws가 쓴다)와 전역 `fetch`(NH)다. `node dev/…` 처럼 서버 밖에서 따로 돌리는 스크립트는 이 스위치를 거치지 않는다.
- 시험: `dev/tests/broker-calls.test.cjs`.

## 14. 키움 호출 관문 (2026-11-21)

키움 REST 호출은 모두 앱키마다 하나씩 있는 관문을 지난다(`kiwoom-gate.js`, server.js에서 axios 기본 인스턴스에 설치). 각 관문은 자기 앱키 호출만 센다.
- 키움 조회(ka · kt000 api-id)가 502를 받으면 관문이 1초 뒤 한 번 더 요청한다(2026-12-08). 주문(kt10000대) · 토큰 발급은 다시 보내지 않는다. 로그: "[키움 관문] <api-id> 502 응답".

- 앱키 구분: 요청의 Authorization 토큰. 추가 계좌 앱키(예: `KIWOOM_APPKEY_28`)는 토큰을 얻을 때 관문에 등록되고, 등록되지 않은 토큰은 기본 앱키(main)로 본다.
- API별 칸: api-id마다 1초에 4건까지(키움 한도 "유량=5"보다 하나 적게). 앱키 전체: 1초에 12건까지(1701 "전체 요청 개수" 한도는 수치를 몰라 여유를 둔 값).
- 칸이 차면 그 호출만 기다리고, 다른 API는 기다리지 않는다. 주문 · 계좌(api-id가 kt로 시작)는 기다리는 조회보다 먼저 보낸다.
- 429 · [1700] · [1702]를 받으면 그 API 칸을, [1701]이면 그 앱키 전체를 1초 쉬게 한다. 재시도는 하지 않는다(재시도가 한도를 더 태운다).
- 토큰 발급(`/oauth2/`)과 웹소켓 실시간은 관문을 지나지 않는다.
- 10분마다 기다림이나 한도 초과가 있었으면 server_debug에 `[키움 관문] main 앱키 · 보냄 … · 기다림 … · 한도 초과 …`를 남긴다.
- 관문은 서버 한 프로그램 안에서만 센다. 같은 앱키를 다른 서버(예: 로컬 PC)가 함께 쓰면 서로 모르므로, 로컬은 13절대로 증권사 호출을 꺼 둔다.
- 시험: `dev/tests/kiwoom-gate.test.cjs`.
