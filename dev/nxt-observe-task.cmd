@echo off
cd /d D:\Program\MarketThrough
"C:\Program Files\nodejs\node.exe" dev\nxt-open-observe.cjs 07:50 >> outputs\scheduled\nxt-observe-20261208.log 2>&1
schtasks /delete /tn MarketThrough-20261208-nxt-observe /f >nul 2>&1
