@echo off
cd /d D:\Program\MarketThrough
"C:\Program Files\nodejs\node.exe" dev\entry-live-test.cjs --acct 28 --base open >> outputs\scheduled\entry-open-20261208.log 2>&1
if not errorlevel 1 "C:\Program Files\nodejs\node.exe" dev\entry-live-exit.cjs --acct 28 --base open >> outputs\scheduled\entry-open-20261208.log 2>&1
schtasks /delete /tn MarketThrough-20261208-entry-open /f >nul 2>&1
