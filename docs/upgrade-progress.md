# Offer Harvester 升级进度（GLM 实施日志）

本文件是升级任务的进度与验证证据记录。不含个人数据、登录态或证件信息。

## 环境基线（2026-09-06 确认）

- 分支 `main`，起点 HEAD `cca0d4d`。
- Python 3.13.7 / bun 1.3.14 / node v24.15.0。
- 基线测试：`test_core.py` 28 通过；`providers.test.ts` 26 通过（两者在改动前后均保持通过）。

## 历史线索核验结果（任务书 §1，全部属实）

1. `sync_seen.ts` 搜索后才去重 + 简单 CSV 切分 → 已重写为两阶段 + 标准 CSV 解析。
2. `--review`/`--retain-all` 已有独立 Chrome → 保留并升级为统一会话注册（browser_session）。
3. `/rank` 直接改 seen_jobs.json → 新增 `ingest-seen` 吸收通道，目录仍是唯一权威。
4. 前端单页 591 行 → 路由化（/jobs、/jobs/[jobId]、/dashboard 四分区）。
5. 「无明确回执仍记录 submitted」→ 已改为 `submission_unknown` 并阻止自动重试。
6. `/scrape` 无 commands 文件 → AGENTS.md 指针已修正（实为 job-scraper SKILL）。

## 需求状态总表

| 需求 | 状态 | 实现位置 | 验证 |
|---|---|---|---|
| R1 增量采集边界 | 完成 | `job_catalog.plan_sync/commit_sync`、`sync_seen.ts`、`discover.py` | `test_job_catalog.py` 11 项 + 真实两轮同步：第二轮新增 0、详情请求 0、缓存命中 4 |
| R2 统一身份与写入 | 完成 | `job_identity.py`、`job_catalog.py`、`job_service.py`（Bun↔Python JSON 通道） | 身份稳定性/tenant/Moka fragment/跟踪参数全部有断言 |
| R3 关闭/过期/重现 | 完成 | `source_state` 枚举 + 读取时按 deadline 推导 expired | 403/404/429/timeout 不关闭；关闭重现同 job_id 有断言 |
| R4 旧数据迁移 | 完成 | `migrate_legacy.py`（backup/preview/apply/restore/report） | 幂等、预览不写、引号 CSV、扩展字段、恢复，12 项断言 |
| R5 Chrome 常驻审核 | 完成 | `browser_session.py` + browser.py 接管 retained 路径 + tab 映射 | 真实系统 Chrome 跨进程 12/12：进程 A 退出→浏览器存活→字段保留→进程 B 重连→人工修改不丢 |
| R6 提交状态一致性 | 完成 | `state.py`、`apply_one.py`、`review_submit.py`、`run_batch.py` | 15/15：unknown 阻止重投、回执才转 submitted、确认关卡每次新输入 |
| R7 双站后端+操作链 | 完成 | `dashboard.py`（jobs/queue/tasks/browser/decisions/duplicates API）、`tasks.py`+`job_tasks.py`、前端路由 | HTTP 集成 25/25 + 浏览器实测收藏/入队/刷新持久 |
| R8 公私隔离 | 完成 | 公开字段白名单 + OH_PUBLIC_MODE + Host/Origin 校验 + 导出白名单 | 公开模式 8/8（私人接口 404）；canary 注入测试无泄漏 |
| R9 /jobs 视觉交互 | 完成 | `app/jobs/*`、设计 tokens（亮/暗）、URL 状态同步 | 三尺寸截图（.evidence/），中文搜索/筛选/分页/选中全走 URL |
| R10 私人看板 | 完成 | `app/dashboard/*`（总览/管线/资料缺口/来源） | 截图 + 空态/失败原因展示；状态修改只写本机 |

## 关键修复记录

- `application_store.STATUS_ORDER` 增加 `submission_unknown`（=3，与 applied 同级但需回执才转 applied）。
- `commit_sync` 租约清理修复：失败详情也释放租约（failed_streak 控制重试上限=3）。
- JD 写入门控：列表短摘要不得覆盖完整详情缓存；`use_list` 仅在无既有详情时可用。
- `export_seen_view` key 改为 `provider:source_job_id`（修复重复迁移造新身份的 bug）。
- **前端框架迁移：vinext 1.0.0-beta.3 → 标准 Next.js 16**。原因：vinext beta（含 beta.9）对任意带查询串的
  首屏请求永久挂起 Suspense（dev/prod、升级后均复现，浏览器实测证据）；`<Suspense>` 边界包客户端页 + 查询串
  是触发条件。已移除该模式并切换 `next dev/build/start`（`--hostname` 参数同步修改）。
  自定义 `useQueryParams`（useSyncExternalStore + history 补丁）替代 useSearchParams。
- Windows 下 Bun spawn `python`：候选解析 python/python3/py；cwd 必须是路径字符串而非 URL。

## 测试与验证证据汇总

- `python automation/apply_bot/tests/test_core.py` → 28 passed
- `python automation/apply_bot/tests/test_job_catalog.py` → 11 passed（含验收 A 全部要点）
- `python automation/apply_bot/tests/test_submission_states.py` → 15 passed
- `python automation/apply_bot/tests/test_dashboard_api.py` → 25 passed（需服务运行；本次已跑）
- `python automation/apply_bot/tests/test_browser_session_integration.py` → 12 passed（真实系统 Chrome）
- `bun test ./.agents/skills/company-careers-search/cli/src/providers.test.ts` → 26 pass
- 真实同步：`bun run automation/sync_seen.ts --sources tencent,hotjob --keyword 数据分析 --limit 8 --write`
  连续两轮第二轮均为 `新增 0 / 详情请求 0 / 缓存命中 4`（运行历史 SQLite 可查）
- 公开模式隔离：8766 端口 8/8；canary（收藏/排名/简历路径/队列原因）未泄漏到公开 API 与导出
- 性能：10,000 条隔离记录，全部查询 119–287ms，每页固定 30 条（payload 17KB）
- 前端：`tsc --noEmit` 0 错误；`eslint` 0 错误；`next build` 成功；`next start` 生产启动 + 路由 200
- 截图证据：`.evidence/`（亮/暗 × 1440/390，六个页面）

## 本地提交与运行状态（最终）

- 本地提交（未 push）：
  - `c44d108` feat: unified job catalog with two-phase incremental sync
  - `2495b1e` feat: retained review sessions and honest submission states
  - `acb2061` feat: dual-site frontend and isolated public API
- 正式实例运行中（真实数据库）：`python -m apply_bot.dashboard --prod` →
  http://127.0.0.1:4173/jobs（4 个真实岗位：德勤 1 + 腾讯 3，均有详情）+ /dashboard。
- providers.test.ts 适配新架构：runSync 增加服务注入点；tracker 读取失败现在
  让整轮运行显式失败（不再静默跳过排除逻辑）；26/26 通过。

## 已知限制 / 待验收

1. **真实门户 fill-only 未执行**：需要用户在场完成腾讯招聘扫码登录；命令已就绪（见使用说明）。
2. BOSS 等受限适配器未获得新提交能力（有断言）；`fill_job` 任务对无适配器来源明确报错。
3. `review_submit`（恢复审核后提交）未做真实门户演练——依赖真实 fill-only 先产生审核页面。
4. CLI 冒烟测试（tencent/shixiseng smoke.test.ts 共 8 项）在本机 spawnSync 环境下失败，
   干净基线（git stash 后）复现同样失败，属既有环境问题、非本次回归；解析类测试 33 项全过。
5. 深色主题下 Fluent 输入控件在首帧可能短暂显示浅色（FluentProvider 水合时序），交互后正常。

## 阻塞记录

- 真实门户验收需用户登录（唯一外部依赖）；其余全部完成。


## D1 消费级体验样板（2026-09-06）

见 `docs/D1_CONSUMER_UX_REPORT.md`：四入口外壳、演示状态机、九类页面、五宽度验证、接口缺口清单。提交与运行说明随附。
