# D2 本机真实流程实施记录

基线 `cd0086e`；分支 `codex/d2-real-local-flow`。用户已授权 D2 开发，并明确本轮只做开发与隔离测试，真实门户调试留待后续，不上传真实资料、不执行真实投递。

## 实施范围

1. 本机简历导入、解析草稿、逐项核对、统一资料和偏好；保留原件，拒绝保存证件号。
2. 基于岗位正文和确认事实的结构化评估、定向材料、真实单页 PDF、文字与版式检查。
3. 复用岗位目录、申请表、准备队列、固定任务和 Chrome；补充材料/授权/审核元数据，不另建事实源或申请系统。
4. 真实准备与检查界面、后台进度、登录/验证/异常恢复、当前表单与文件绑定、逐岗位单次确认和回执。
5. 一键启动、自检、隔离数据库与文件的自动化测试；回归 D1 演示和旧看板。

## 实现选择

- 资料继续由 `model.load_profile()` 合并原 `profile.json` 与用户确认的补充档案；版本根据实际事实内容计算，避免另造独立 profile。
- 本机默认采用可追溯的事实匹配、经历选取和顺序调整，不依赖未配置的大模型密钥，不将关键词匹配伪称完整 AI 面试评估。所有材料事实必须可追溯至确认资料。
- 复用批准的 `onepagecv` 单页模板。原文件在当前仓库缺失，从同一项目组已有样式迁入，移除个人姓名元数据。生成文件保存在被忽略的 `cv/generated/`。
- 新私人接口沿用回环地址、公开/私人分离；文件通过材料身份访问，拒绝任意路径。
- 不新增付费服务、云端部署、账户或手机跨设备控制。D2 开发测试结果与真实门户验证分开报告。

## 已实现路径

| D2 项目 | 主要位置 | 当前行为 |
|---|---|---|
| 真实岗位与四入口 | `app/components/consumer-home.tsx`、`app/jobs/`、`app/lib/consumer.ts` | 默认真实模式；真实收藏、城市/关键词查询、分页、申请与材料列表；保留演示和旧看板 |
| 导入与确认资料 | `consumer_profile.py`、`consumer-profile.tsx` | PDF/DOCX 原文与未确认草稿；逐项编辑与明确确认；补充档案进入原 `model.load_profile()`；版本冲突拒绝覆盖 |
| 评估与真实材料 | `consumer_materials.py`、`cv/onepagecv.sty` | 对照岗位正文与确认事实，生成真实单页 PDF，检查文字、联系方式、页数和边界，保留快照、文件名、哈希与省略条目 |
| 单岗位准备任务 | `consumer.py`、`tasks.py`、`job_tasks.py` | 保存具体岗位、材料版本、范围授权；串行准备与填写；填写只使用绑定的文件和事实快照；官网手动模式只生成材料 |
| 原页面与图形审核 | `consumer_browser.py`、`confirm.py`、`consumer-flow.tsx` | 用已登记 CDP target 精确重连；当前页面截图、校验问题、字段清单；图形确认经现有确认模块，旧 CLI 确认行为保留 |
| 防重复与结果记录 | `consumer_store.py`、`consumer_browser.py` | 确认令牌绑定材料、资料、岗位和页面指纹；5 分钟有效、单次消费；外部点击前持久化尝试；无回执或点击后异常保持未知并锁定 |
| 启动与故障说明 | `consumer_launch.py`、`启动求职助手.cmd` | 本机自检、按需构建、后台服务、复用同版本进程、明确故障说明；不安装系统软件、不开放局域网 |

新增 SQLite 表只保存导入草稿、材料、准备范围、审核和提交尝试元数据；岗位和申请仍使用原表。`sqlite_connection.py` 修复原连接上下文只提交但不关闭连接的问题，避免网页轮询累积句柄。服务恢复不会重跑未完成的外部操作；任务落盘失败不会留下无法执行的排队请求。

私人 GET/文件接口也校验 Host/Origin；`OH_PUBLIC_MODE=1` 下新接口为 404。材料下载通过身份查询，校验路径在受管目录及文件哈希，拒绝客户端提供任意路径。证件号码在导入与保存前拒绝，审核截图遮盖敏感输入与 iframe；iframe 内容需在原页面人工核对。

## 隔离验收（2026-09-09）

| 检查 | 结果与证据 |
|---|---|
| D2 后端 | `test_consumer.py` 16/16；包括真实 PDF 编译、DOCX 草稿不自动确认、资料版本冲突、条件不一致、文件被替换、跨线程竞争确认、审核过期、表单变化、无回执、点击后异常、重启锁与任务写盘失败 |
| 基础后端 | `test_core.py` 28/28；`test_job_catalog.py` 11/11；`test_submission_states.py` 15/15 |
| D1 演示引擎 | `demo-engine.test.ts` 21/21；保留原单次确认、版本、恢复与人工核实行为 |
| 真实网页链路 | `tests/consumer_browser.py`：实际 Next.js → 独立 Python API/SQLite/资料目录 → 测试专用本地招聘页；导入与确认、真实收藏、材料生成、实际文件上传、填写、审核、单次提交与本地回执通过 |
| 上传身份 | 本地测试门户收到的文件名与哈希与材料记录一致；刷新后上传仍为 1 次；明确确认前提交为 0 次，确认并刷新后为 1 次 |
| 真实界面布局 | 浅/深色 × 320/390/768/1440 × 今天/岗位/资料/准备/申请/旧看板，共 48 组无横向溢出；页面脚本错误 0；测试中外站请求 0 |
| D1 浏览器回归 | 引导、正常/未知回执、双标签竞争、刷新恢复、旧确认失效、Sheet 焦点、查询收藏、真实/演示切换与旧看板编辑通过；原 30 组响应式检查通过 |
| PDF 视觉 | 实际 LuaLaTeX 输出 1 页，PyMuPDF 文字与边界检查通过；完整 PNG 已人工查看，中文可读，无裁切和叠字。测试简历为虚构资料 |
| 构建 | TypeScript、ESLint、Next.js 生产构建通过 |
| 一键启动 | `consumer_launch --no-browser` 实际拉起本机服务，`--check` 用于查看组件状态 |

证据位于被忽略的 `.evidence/d2-20260909/`：`consumer-browser-results.json`、`d1-regression/browser-results.json`、`fixture-resume.pdf/png`、`real-*-light/dark-390/1440.png`、`application-review-light-1440.png` 等。截图里的公司、资料和回执均为本地测试数据。旧看板最初在 320 像素溢出 22 像素，已通过分类栏换行修复；较长匹配依据可展开查看。

## 复验命令

```powershell
python automation/apply_bot/tests/test_core.py
python automation/apply_bot/tests/test_job_catalog.py
python automation/apply_bot/tests/test_submission_states.py
$env:OH_TEST_PDF='1'
$env:OH_TEST_EVIDENCE="$PWD/.evidence/d2-20260909"
python automation/apply_bot/tests/test_consumer.py
cd automation/dashboard
bun test tests/demo-engine.test.ts
node node_modules/typescript/bin/tsc --noEmit
bun run lint
npm run build
cd ../..
# 启动生产前端后再运行浏览器测试；不要在测试途中重新构建。
python automation/dashboard/tests/consumer_browser.py
python automation/dashboard/tests/browser_regression.py --out .evidence/d2-20260909/d1-regression
```

浏览器测试使用独立的临时数据库、档案、生成目录和本地门户，通过测试模块注入适配器；生产代码不存在模拟提交开关。后端测试的 `OH_*_PATH` 环境覆盖用于隔离文件，真实档案不作为测试输入。

## 明确保留的后续工作

1. D2 任务书第 9 项“真实门户贯通到审核页”，按用户“先开发和隔离测试，后面再调试”留待后续。未用真实简历执行上传、填写或投递，也不能用本地回执宣称真实门户已验收。
2. 当前自动识别采用文字分组规则，多段经历可能合并；需用户核对。扫描件 OCR、完整大模型匹配评估、AI 叙述改写尚未接入。
3. D3 的手机跨设备访问、同步、设备配对和独立手机应用未实现。手机软键盘、中文输入法及真实设备操作还需实机验证。
4. 尚未组织 5 人可用性测试；当前“易用”依据是界面检查与自动化路径验证，不是用户研究结论。
