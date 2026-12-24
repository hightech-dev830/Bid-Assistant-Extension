@echo off
rem Web dashboard in development mode: http://localhost:5173/dashboard/
rem Needs the backend running (backend\run.bat); /api is forwarded to it.
cd /d "%~dp0"
if not exist node_modules call npm install
call npm run dev
