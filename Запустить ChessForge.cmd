@echo off
chcp 65001 >nul
title ChessForge — Local Server
where node >nul 2>&1
if errorlevel 1 (
  echo [ChessForge] Node.js не найден в PATH. Установите Node.js LTS: https://nodejs.org/
  pause
  exit /b 1
)
node "%~dp0scripts\serve-local.mjs" %*
if errorlevel 1 pause
