@echo off
rem usage: open-observe-task.cmd night^|morning TASKNAME  (deletes its own task when done)
cd /d D:\Program\MarketThrough
"C:\Program Files\nodejs\node.exe" dev\open-observe-week.cjs %1 >> outputs\scheduled\open-observe-week.log 2>&1
schtasks /delete /tn %2 /f >nul 2>&1
