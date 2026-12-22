# 멀티 트래킹 화면 PNG 저장(2026-12-12)

매일 00:30에 멀티 트래킹 화면(스크롤 아래까지 한 장)을 `outputs\multi-tracking-image\multi-tracking-YYYY-MM-DD.png`로 저장한다. HTS PC의 Windows 작업 스케줄러가 AI 없이 실행한다.

- 추세 설정은 사용자가 어떻게 골라 두었든 항상 '전체'로 두고 저장한다(2026-12-22). 사용자의 서버 설정(추세)은 바꾸지 않고, 저장이 끝나면 화면의 추세도 원래 설정으로 되돌린다. 서버 화면에 이 기능이 없으면(배포 전) 저장하지 않고 로그만 남긴다.
- 어제가 거래일이 아니면(주말 · 휴장일) 저장하지 않고 로그만 남긴다. 이미 저장된 날은 건너뛴다(`--force`로 다시 저장).
- 지금 띄워 둔 브라우저는 쓰지 않는다. 설치된 크롬(없으면 엣지)을 별도 프로필로 열고, 로그인 상태는 이 폴더의 `profile`에 저장한다.
- 결과 · 실패는 `outputs\multi-tracking-image\capture.log`에 남는다. 로그인이 풀리면 `로그인필요.txt`가 생기고 Windows 알림이 뜬다.
- 로그인은 서버 규칙상 30일이 지나면 풀린다. 25일부터 알림이 뜬다.

## HTS PC에 처음 설치
1. 이 폴더(`scripts\multi-tracking-image`)를 HTS PC의 `D:\Program\MarketThrough\scripts\multi-tracking-image`로 복사한다(저장 폴더도 같은 프로젝트 폴더 아래 `outputs\multi-tracking-image`가 된다).
2. 그 폴더에서 `npm install`(puppeteer와 크롬을 받는다).
3. `로그인.cmd`를 실행해 뜬 브라우저(설치된 크롬, 없으면 엣지)에서 로그인한 뒤 **그 창을 닫는다**. 창을 닫으면 스크립트가 로그인 상태를 확인해 저장한다.
4. 시험: `run.cmd --force`를 실행해 PNG가 저장되는지 본다(어제가 거래일일 때).
5. 작업 스케줄러 등록(PowerShell): `schtasks /Create /TN "MarketThrough-MultiTrackingPng" /SC DAILY /ST 00:30 /TR "D:\Program\MarketThrough\scripts\multi-tracking-image\run.cmd" /IT /F`
