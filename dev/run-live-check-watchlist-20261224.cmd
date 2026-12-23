@echo off
cd /d D:\Program\MarketThrough
"C:\Program Files\nodejs\node.exe" dev\live-check-watchlist-20261224.cjs --label %1 > outputs\scheduled\MarketThrough-20261224-%1-watchlist.out.log 2>&1
schtasks /delete /tn MarketThrough-20261224-%1-watchlist /f >nul 2>&1
