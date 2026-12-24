@echo off
rem Opens Flandre in an Edge window of its own that may play sound without a click (speech inbox).
rem OBS and T3 Code do not need this. Extra options for the address can be given: open-flandre.cmd "&bg=none&ui=0"
start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "--app=http://127.0.0.1:5183/?model=flandre%~1" --autoplay-policy=no-user-gesture-required "--user-data-dir=%LOCALAPPDATA%\las-flandre-edge" --no-first-run
