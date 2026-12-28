@echo off
rem Remplace adb pour scrcpy sur les box dont adb n'a pas acces a l'ecran (voir README) :
rem le serveur scrcpy y demarre avec le compte "system" au lieu de "shell".
setlocal DisableDelayedExpansion
set "ARGS=%*"
"%~dp0adb.exe" %ARGS:app_process=su 1000 app_process%
