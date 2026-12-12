@echo off
rem 작업 스케줄러가 부르는 파일. 이 폴더에서 capture.cjs를 실행한다(결과는 outputs\multi-tracking-image\capture.log에 남는다).
cd /d "%~dp0"
node capture.cjs %*
