@echo off
cd /d D:\Program\MarketThrough
"C:\Program Files\nodejs\node.exe" dev\entry-live-test.cjs --acct 28 --base nxt >> outputs\scheduled\entry-nxt-20261208.log 2>&1
if not errorlevel 1 "C:\Program Files\nodejs\node.exe" dev\entry-live-exit.cjs --acct 28 --base nxt >> outputs\scheduled\entry-nxt-20261208.log 2>&1
schtasks /delete /tn MarketThrough-20261208-entry-nxt /f >nul 2>&1
