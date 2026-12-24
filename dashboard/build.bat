@echo off
rem Builds the web dashboard into dist\. The backend then serves it at http://127.0.0.1:8765/dashboard/
cd /d "%~dp0"
if not exist node_modules call npm install
call npm run build
