@echo off
rem Fetches job links into the Bid Assistant database, again after each
rem interval set on the dashboard's Settings page. Pass --once for a single run.
cd /d "%~dp0"
if not exist ..\backend\.venv\Scripts\python.exe (
  echo Run backend\run.bat once first: this script uses the backend's Python environment.
  exit /b 1
)
..\backend\.venv\Scripts\python job_fetcher.py %*
