@echo off
rem Run by Windows Task Scheduler. Results are logged to outputs\multi-tracking-image\capture.log
cd /d "%~dp0"
node capture.cjs %*
