@echo off
chcp 65001 >nul
title Offer Harvester
pushd "%~dp0automation"
python -m apply_bot.consumer_launch
if errorlevel 1 pause
popd
