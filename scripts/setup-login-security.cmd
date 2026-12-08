@echo off
title SETUP for xingyu.global
rem Double-click to set up the sign-in for xingyu.global/admin.
cd /d "%~dp0.."
python scripts\setup_login_security.py
echo.
pause
