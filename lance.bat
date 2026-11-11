@echo off
:: electron.exe est une appli fenetree : pas de console noire qui reste ouverte pendant la session.
:: Chemin relatif au .bat : marche aussi depuis un raccourci. Le point final evite un antislash avant le guillemet.
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
