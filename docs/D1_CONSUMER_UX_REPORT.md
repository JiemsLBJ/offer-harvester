# D1 体验样板实施说明（2026-09-06）

基线核对：设计检查基线为 `1c5d810`，本次执行时 HEAD 即该提交，工作树无用户未提交修改。设计输入：`docs/CONSUMER_PRODUCT_DESIGN_V1.md`、`docs/GLM_CONSUMER_UX_HANDOFF.md`。本文件记录 D1 的实现位置、演示/真实边界与接口缺口，供样板评审。

## 路由与导航

| 路由 | 内容 | 数据 |
|---|---|---|
| `/today` | 最重要的待办 → 其他待办 → 推荐岗位 | 演示 |
| `/jobs`、`/jobs/[jobId]`、`/jobs/[jobId]/prepare` | 搜索/筛选/详情/匹配依据/准备向导 | 演示；`?mode=real` 或「我的→切换真实模式」时接 `/api/jobs`、`/api/private/jobs` |
| `/applications`、`/applications/[applicationId]` | 分类列表、时间线、检查并提交、演示回执/人工核实 | 演示 |
| `/me`、`/me/resumes`、`/me/preferences`、`/me/devices`、`/me/service-status` | 分组设置、简历版本、偏好、设备（未实现标注）、真实服务状态 | 混合（service-status 为真实 API） |
| `/onboarding` | 想找什么 → 简历（可跳过/无简历路径）→ 识别核对 | 演示 |
| `/dashboard*` | 兼容重定向：→ /applications、/me/preferences、/me/service-status | — |

四入口（今天/找工作/投递/我的）：桌面侧栏 216px，手机底栏（图标+文字，44px 触控），顺序一致。实现：`app/components/app-shell.tsx`；设计 token 重写在 `app/globals.css`（`#F5F5F7/#111214`、主按钮 `#0066CC/#73B5FF`、12/20/24px 圆角、16px 正文、手机主按钮 50px 实测）。

## 演示数据与状态机

- `app/lib/demo/data.ts`：6 个虚构岗位（云杉科技/澜途数据/星野智能/青梧咨询/远帆集团/北辰银行），覆盖匹配等级三种文案、薪资未公布、无截止、仅官网申请；虚构资料（李晓阳·演示）含教育/项目/技能与 2 项待补充。
- `app/lib/demo/store.tsx`：localStorage（`oh-demo-v1`）；按岗位独立申请（幂等，重复操作回到现有申请）；阶段事件推进（无假百分比，`ActivityLine` 不定进度）；刷新后瞬时状态转 `interrupted`（保留已完成内容）；提交确认绑定申请+材料版本、单次使用；回执标注「演示回执」。
- 场景分支：normal（全流程）／missing（就地补每周可到岗天数→重生成→继续）／login（暂停等用户完成登录）／site_down（填写中断、内容保留、稍后再试）／unknown_result（无回执→`submission_unknown`→阻止自动重投→人工核实→由你确认）／manual_only（仅官网路径）。
- `app/lib/display.ts`：集中状态映射（display label/tone/next_action/blocking/can_prepare/can_fill/can_submit/evidence），对应任务书 §五 与设计文档 §7 的文案表。

## 已验证（浏览器实测，1440 与 390，另 DOM 断言覆盖 320/768/1024）

1. 正常路径：onboarding → 今天空态/推荐 → 找工作 → 详情（匹配三段说明）→ 收藏 → 准备（范围授权 → 四阶段推进）→ 材料预览+调整说明（事实标注）→ 检查并提交（提交信息/附件名/版本/截图时间标注）→ 确认对话框（勾选+单次说明）→ 已投递+演示回执 → 刷新后持久。
2. 缺资料：澜途数据——暂停在「还需补充 1 项」，就地填写后重生成简历并跑到检查步骤。
3. 需登录：星野智能——填写中断于登录步骤，简历已保留，用户确认后继续。
4. 网站不可用：远帆集团——填写中断，明确「内容已保留、稍后可继续」，不标关闭。
5. 提交结果待核实：青梧咨询——提交无回执 → `submission_unknown`（自动重试已暂停）→「我已核实」→ 填写说明 → 「已投递 · 由你确认」持久化。
6. 响应式：320/390/768/1024/1440 无横向溢出；≤1023 底栏、≥1024 侧栏；手机主按钮 50px；深色主题 bg=#111214（DOM 验证）。
7. 工程验证：`tsc --noEmit` 0 错误；`eslint` 0 问题；`next build` 全路由成功；`next start` 路由 200（`/dashboard` 307 重定向）；`test_core.py` 28 通过（后端未改动）。

截图（`.evidence/d1-*.png`，10 张）：onboarding、today、详情匹配说明、准备授权、阶段推进、材料预览、提交确认、已投递回执、缺资料、手机投递列表（四分支状态同屏）。

## 演示/真实边界

- 演示数据只存在于浏览器 localStorage；不上传文件、不触达真实投递会话、不发送邮件、不调用真实提交。
- 真实可用的接口：`/jobs?mode=real`（公开岗位查询）、详情（`/api/private/jobs`）、`/me/service-status`（来源健康，来自 `/api/dashboard`）、主题切换。
- 明确标注的未实现界面：`/me/devices`（连接设备「即将推出」，说明手机当前打不开本机服务）；提交确认弹窗注明「演示回执」。

## 接口缺口清单（D2 范围）

1. 简历上传与解析服务（文件导入→解析草稿→逐项确认→写回统一事实来源）；当前 `fill_job` 只上传已绑定简历。
2. 岗位评估与定向简历生成的受控任务（`/rank`、`/apply` 工作流的服务化封装；任务返回 task_id/phase/action_required/error_code/材料版本）。
3. 准备向导与真实队列/任务打通：`startPreparation` → `POST /api/queue` + `POST /api/tasks(fill_job)`，结构化进度（当前 `/api/tasks` 只有 progress 消息）。
4. ApplicationViewModel 服务端化（display_status/next_action/blocking_reasons/can_* 由后端推导，前端 `lib/display.ts` 的演示映射下沉）。
5. 图形化逐岗位提交确认（衔接 `confirm.py`/`review_submit.py`，绑定页面状态、短时有效、单次使用；当前不能也不允许用状态修改接口冒充提交）。
6. 登录/验证码的真实状态上报（当前演示分支由按钮触发，需要常驻浏览器会话的真实状态）。
7. 服务状态页的「来源刷新」按钮与 `/api/tasks(refresh_source)` 打通。
8. 手机可达（D3）：认证、隔离、设备配对、HTTPS/PWA；当前 API 仅回环。

## 待测目标（未执行）

5 位无 AI 经验用户测试（≥4 位完成找岗位→收藏→准备→查看材料；全部能区分「填写好了」vs「已投递」）——待样板评审后组织。
