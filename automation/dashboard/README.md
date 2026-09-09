# Offer Harvester 双站：岗位发现 + 求职进度中心

**D2 本机真实流程已接入**：双击仓库根目录的 `启动求职助手.cmd`，进入真实资料、简历生成、申请准备与逐岗位审核界面。首次需要已有 Python、Node.js、Chrome 与简历排版环境；启动器会自检并提示缺失项。具体步骤和当前限制见 [D2 本机使用说明](../../docs/D2_LOCAL_USAGE.md)，实现及测试见 [D2 实施记录](../../docs/D2_IMPLEMENTATION.md)。真实门户联调按用户要求留到后续。

本机两个入口共用一个 Next.js 前端（`automation/dashboard/`）与一个 Python API
（`python -m apply_bot.dashboard`，端口 8765）：

- **岗位发现** `/jobs`、`/jobs/<jobId>`：统一岗位目录的公开字段视图
  （搜索/城市/来源/工作模式/在招状态/排序/分页/facets 全部反映到 URL）。
  私人叠加（收藏、队列、匹配度）走独立私人接口；公开接口不接受也不输出任何
  依赖个人档案的字段。
- **投递看板（私人）** `/dashboard`：总览（今日待办/待审核/资料缺口/临近截止/
  面试/结果待核实/当前浏览器）、投递管线（看板+紧凑列表）、资料缺口、来源监控
  （每轮运行的列表/详情请求数、缓存命中、新增/更新/未变化、失败、truncated）。
- 后台任务：来源刷新与自动填写在单 worker 线程串行执行，请求立即返回 task ID，
  前端轮询进度；只接受登记过的固定任务类型，不接受任意命令或路径。
- 前端构建：标准 Next.js 16（`npm run dev|build|start`；2026-09 从 vinext beta
  迁移，原因见 `docs/upgrade-progress.md`：vinext 对带查询串的首屏请求永久挂起）。

## 启动

```powershell
cd automation
python -m apply_bot.dashboard          # dev 前端 + API
python -m apply_bot.dashboard --prod   # 生产构建前端（先在 dashboard/ 运行 npm run build）
```

完整说明（含公开只读模式、迁移、浏览器会话管理、真实门户验收）见 `docs/usage.md`。

命令会启动只绑定 `127.0.0.1` 的数据 API 和网页，并打开
`http://127.0.0.1:4173/`。按 `Ctrl+C` 同时停止两项服务。

仅启动数据 API：

```powershell
python -m apply_bot.dashboard --api-only
```

## 能力

- 总览：岗位总数、推进中、面试、Offer、活动节奏、渠道分布。
- 投递管线：准备中、已投递、面试、结果四阶段；可更新状态、下一步、日期、
  地点、行业、联系人、标签和备注。
- 表单学习：每次填表后保存字段的静态结构，不保存输入框值；显示缺失资料、
  未映射字段、出现次数和岗位上下文。
- 资料补全：用户明确填写后写入本机 `supplemental_profile.json`，下一次投递由
  `model.load_profile()` 合并，并由通用学习回填器尝试填写同站同字段。
- 来源监控：按通用平台、重点公司官网和历史来源分组；区分日常主来源、按需浏览器
  来源、人工辅助和未接入；显示最近运行、发现/新增数量、空结果、失败原因与岗位数。
- 来源地图中的“未接入”是开发清单，不代表已经成功爬取；启用来源的每次真实运行会
  单独记为正常、空结果警告或失败。
- 兼容同步：网页中的规范状态会同步回 `job_search_tracker.csv`，供 `/outcome`、
  `/interview` 与原有报告流程继续使用。

## 隐私与安全

- API 只监听 `127.0.0.1`，不向局域网或公网开放。
- 数据库、补充档案、审计日志与截图均已 gitignore。
- 抓取运行通过 SQLite 与 `state/source_runs.jsonl` 保存在本机。
- 表单快照不读取 `input.value`。
- `identity.id_card` 路径在模型加载和网页写入两层被拒绝；身份证号只能在单次
  投递确认时人工输入，永不持久化。
- 网页更新岗位状态不会触发第三方网站提交或发送消息。

## 开发验证

```powershell
cd automation\dashboard
npm install
npm run build
npx tsc --noEmit
```
