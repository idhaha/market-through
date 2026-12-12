@echo off
rem Run once (and about every 30 days): log in to MarketThrough in the browser window, then close the window.
cd /d "%~dp0"
node capture.cjs --login
pause
