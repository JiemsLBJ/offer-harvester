# Offer Harvester 使用说明（升级后）

本机双站 + 常驻审核浏览器 + 统一岗位目录。所有服务只绑定 `127.0.0.1`，
私人数据（数据库、登录态、简历、追踪表）全部留在本机并被 `.gitignore` 排除。

## 1. 安装与首次启动

```powershell
# 依赖
pip install -r automation/apply_bot/requirements.txt   # Python 3.10+
cd automation\dashboard
bun install        # 或 npm install（Node ≥ 22.13）
cd ..\..

# 首次运行前：把旧数据迁移到统一岗位目录（有旧 seen/apply_log/tracker 时）
cd automation
python -m apply_bot.migrate_legacy migrate --mode preview   # 预览：临时库演练，不写业务数据
python -m apply_bot.migrate_legacy migrate --mode apply     # 应用：先备份（state/backups/），输出映射报告
cd ..

# 启动（API :8765 + 前端 :4173，自动打开浏览器）
cd automation
python -m apply_bot.dashboard
```

生产构建启动（验证用，与 dev 相同功能）：

```powershell
cd automation\dashboard
npm run build
cd ..\..
python -m apply_bot.dashboard --prod        # 前端走 npm start
# 或手动： cd automation\dashboard ; npm start -- --hostname 127.0.0.1 --port 4173
```

只读公开模式（无任何私人接口；私人路由/接口一律 404）：

```powershell
cd automation
OH_PUBLIC_MODE=1 python -m apply_bot.dashboard --api-only
# 公开导出文件（字段白名单，默认 gitignored）：
python -m apply_bot.job_service export-public --out state/public_export.json
```

## 2. 两个网站地址

| 入口 | 地址 | 说明 |
|---|---|---|
| 岗位发现（公开字段） | http://127.0.0.1:4173/jobs | 搜索/筛选/排序/分页/选中岗位全部反映到 URL，刷新、前进后退、复制链接行为一致 |
| 岗位详情 | http://127.0.0.1:4173/jobs/<jobId> | 独立路由，可直接分享/收藏 |
| 投递看板（私人） | http://127.0.0.1:4173/dashboard | 总览/管线/资料缺口/来源监控 四分区 |
| 数据 API | http://127.0.0.1:8765/api/jobs | 公开字段白名单；私人接口在 /api/private/*、/api/queue 等 |

## 3. 真实数据 / 演示模式

系统没有"演示数据开关"：看板永远显示当前业务库的真实内容。开发/测试用
`OH_DB_PATH=<临时路径>` 环境变量把数据库指向临时文件（测试代码即如此做）；
缺数据时页面显示空状态，不会回退到假岗位。

## 4. 刷新招聘来源（增量采集）

```powershell
cd automation
# 推荐：两阶段管线（列表每次可重读；已缓存详情的旧岗位默认零详情请求）
bun run automation/sync_seen.ts --write                                   # 默认五来源
bun run automation/sync_seen.ts --sources tencent --keyword 数据分析 --write
bun run automation/sync_seen.ts --sources company --companies deepseek --keyword 实习 --write
bun run automation/sync_seen.ts --refresh-details --write                 # 显式刷新旧详情（默认关闭 TTL）
python -m apply_bot.discover bytedance --keyword 数据分析 --write          # 浏览器来源（字节/小红书/B站/BOSS）
```

- 每轮运行的计数（列表请求数、详情请求数、缓存命中、新增/更新/未变化、失败、
  truncated/partial、疑似重复）写入 `source_runs`，来源监控页可查。
- 失败的详情不标完成；连续失败 3 次暂停重试，`--refresh-details` 可恢复。
- 关键词搜不到 ≠ 岗位关闭：普通缺失只影响来源新鲜度，不会把岗位标成关闭。

## 5. 收藏、准备队列与自动填写

1. `/jobs` 中点开岗位 → **收藏 / 不感兴趣 / 加入准备队列**（刷新后仍在，服务端持久化）。
2. 入队时绑定定向简历（路径必须在仓库 `cv/` 或 `documents/` 内）；未完成评估会先进入
   「待评估」，未绑材料进入「待材料」，并显示原因。
3. 评估：照常运行 `/rank`（它会更新 seen_jobs.json 并在下次同步时被自动吸收回目录），
   或对单岗位运行 `/apply` 的定向评估。
4. 队列状态变为「待准备」后，点 **启动自动填写** → 后台任务启动可见 Chrome，
   上传定向简历并填表 → 完成后进入「待审核」，浏览器继续保留。
5. 「投递看板 → 管线」中找到该申请，点 **聚焦页面** 切回原浏览器标签页人工审核。

## 6. 人工审核与提交

- **默认只填写不提交。** 最终提交是独立动作，且需要当次确认。
- 审核后在浏览器里人工提交，或使用显式 CLI（会打印确认清单并等输入 `y`）：

```powershell
cd automation
python -m apply_bot.review_submit --application <看板申请ID> --check    # 只读检查页面状态
python -m apply_bot.review_submit --application <看板申请ID>            # 恢复审核任务后提交（逐次确认）
python -m apply_bot.review_submit --application <ID> --mark-submitted "人工在浏览器已提交"
```

- 点击提交但未检测到明确回执 → 记录为 `submission_unknown`（结果待核实），
  **阻止自动重试**；人工核实后用看板改状态或 `--mark-submitted` 标记（来源 user_reported）。

## 7. 浏览器会话管理

```powershell
cd automation
python -m apply_bot.browser_session status     # 本项目存活会话（不启动浏览器）
python -m apply_bot.browser_session tabs       # 列出保留的标签页
python -m apply_bot.browser_session start --url <岗位URL>   # 手动开一个常驻会话
python -m apply_bot.browser_session stop --session <ID>     # 显式停止（只动本项目会话）
```

- 「常驻」= 自动化进程/终端退出后 Chrome 仍在；不承诺系统重启、浏览器崩溃后
  未保存表单可恢复。用户关闭浏览器后状态显示 stopped，重新打开只是重开岗位页。

## 8. 关闭服务

`python -m apply_bot.dashboard` 的终端按 `Ctrl+C` 同时停掉 API 与前端。
常驻审核 Chrome 不随之关闭；需要时用 `browser_session stop` 或手动关闭窗口。

## 9. 旧数据迁移与恢复

```powershell
cd automation
python -m apply_bot.migrate_legacy migrate --mode preview   # 预览
python -m apply_bot.migrate_legacy migrate --mode apply     # 应用（自动备份到 state/backups/）
python -m apply_bot.migrate_legacy restore --backup state\backups\migration-<时间戳>
```

迁移报告（旧 key → 新 job_id 映射、未判定项）在 `state/migration/report-*.json`。
可重复执行（幂等）；预览不写任何业务文件。

## 10. 测试命令（工作目录=仓库根）

```powershell
python automation/apply_bot/tests/test_core.py                      # 投递核心回归（28）
python automation/apply_bot/tests/test_job_catalog.py               # 目录/迁移/状态（11）
python automation/apply_bot/tests/test_submission_states.py         # 提交状态机（15）
python automation/apply_bot/tests/test_dashboard_api.py             # HTTP API（25；先起服务）
python automation/apply_bot/tests/test_browser_session_integration.py  # 真实 Chrome 跨进程（12）
bun test ./.agents/skills/company-careers-search/cli/src/providers.test.ts  # 官网采集（26）
cd automation\dashboard ; npm run lint ; npx tsc --noEmit ; npm run build
```
