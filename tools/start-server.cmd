@echo off
cd /d <repo>
call "C:\Program Files\nodejs\npm.cmd" run dev >> <repo>\server-autostart.log 2>&1
