@echo off
chcp 65001 >nul
title ChessForge Local Server
set "NODE_EXE=node"
where node >nul 2>&1
if errorlevel 1 (
  if exist "C:\Program Files\nodejs\node.exe" (
    set "NODE_EXE=C:\Program Files\nodejs\node.exe"
  ) else (
    echo [ChessForge] Node.js not found in PATH. Install Node.js LTS: https://nodejs.org/
    pause
    exit /b 1
  )
)
"%NODE_EXE%" "%~dp0scripts\serve-local.mjs" %*
if errorlevel 1 pause
