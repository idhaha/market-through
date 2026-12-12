@echo off
rem 처음 한 번(그리고 약 30일마다) 실행: 열린 창에서 MarketThrough에 로그인하면 저절로 닫히고 로그인 상태가 저장된다.
cd /d "%~dp0"
node capture.cjs --login
pause
