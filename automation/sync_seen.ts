// sync_seen.ts — 统一岗位目录的两阶段发现入库（R1/R2）
//
// 流程：
//   0. ingest-seen：把 /rank 对 seen_jobs.json 的外部编辑吸收回目录（目录是唯一权威）
//   1. 列表抓取：各来源 CLI 的 fetchSearch（列表/列表 API 每次同步都可重新请求）
//   2. plan：python -m apply_bot.job_service plan 判定哪些岗位需要详情（两阶段判断在详情请求之前）
//   3. 详情抓取：仅对 plan 判定为 fetch_detail 的候选调用各来源 detail 函数
//   4. commit：python -m apply_bot.job_service commit 事务式写入统一目录 + 来源运行历史
//
// 语义（对应任务书 R1）：
//   - 列表接口再次返回旧岗位是正常现象；已有可用详情且列表无变化信号的岗位
//     不再发详情请求、不重复解析/评分，也不新建队列项。
//   - 列表本身含完整 JD（company 来源）时直接使用，不另发详情请求。
//   - 失败的详情不标为已完成（failed_streak 达到上限后暂停重试，--refresh-details 可恢复）。
//   - 详情 TTL 默认关闭；只有显式 --refresh-details 才重读旧详情。
//
// 用法：
//   bun run automation/sync_seen.ts                    # 预览（不写库）
//   bun run automation/sync_seen.ts --write            # 实际写入统一目录
//   bun run automation/sync_seen.ts --keyword 量化 --location "" --limit 10 --write
//   bun run automation/sync_seen.ts --sources shixiseng,tencent
//   bun run automation/sync_seen.ts --sources company --companies deepseek,zhipu --keyword 实习
//   bun run automation/sync_seen.ts --refresh-details --write   # 显式刷新旧详情
//   bun run automation/sync_seen.ts --no-auto-fit      # 关闭标题关键词快速匹配（fit 全部 unknown）

import { fetchSearch as fetchShixiseng } from "../.agents/skills/shixiseng-search/cli/src/commands/search.js"
import { fetchSearch as fetchTencent } from "../.agents/skills/tencent-search/cli/src/commands/search.js"
import { fetchSearch as fetchLinkedin } from "../.agents/skills/linkedin-search/cli/src/commands/search.js"
import { fetchSearch as fetchFreehire } from "../.agents/skills/freehire-search/cli/src/commands/search.js"
import { fetchSearch as fetchHotjob } from "../.agents/skills/hotjob-search/cli/src/commands/search.js"
import { fetchSearch as fetchCompany } from "../.agents/skills/company-careers-search/cli/src/commands/search.js"
import { fetchDetail as detailTencent } from "../.agents/skills/tencent-search/cli/src/commands/detail.js"
import { fetchDetail as detailShixiseng } from "../.agents/skills/shixiseng-search/cli/src/commands/detail.js"
import { fetchDetail as detailLinkedin } from "../.agents/skills/linkedin-search/cli/src/commands/detail.js"
import { fetchDetail as detailFreehire } from "../.agents/skills/freehire-search/cli/src/commands/detail.js"
import { fetchDetail as detailHotjob } from "../.agents/skills/hotjob-search/cli/src/commands/detail.js"
import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"

const AUTOMATION_DIR = Bun.fileURLToPath(new URL(".", import.meta.url))

// ---------------------------------------------------------------------------
// Python 统一服务通道（结构化 JSON over stdin/stdout）
// ---------------------------------------------------------------------------

let pythonBin: string | null = null

async function resolvePython(): Promise<string> {
  if (pythonBin) return pythonBin
  for (const candidate of ["python", "python3", "py"]) {
    try {
      const probe = Bun.spawn([candidate, "-c", "print(1)"], { stdout: "ignore", stderr: "ignore" })
      if ((await probe.exited) === 0) { pythonBin = candidate; return candidate }
    } catch { /* 下一个候选 */ }
  }
  throw new Error("未找到可用的 Python（python/python3/py）；统一目录服务需要 Python")
}

async function pythonService(command: string, payload: Record<string, unknown>, args: string[] = []): Promise<any> {
  const bin = await resolvePython()
  const proc = Bun.spawn([bin, "-m", "apply_bot.job_service", command, ...args], {
    cwd: AUTOMATION_DIR,
    stdin: command === "ingest-seen" || command === "export-seen" ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.stdin) {
    proc.stdin.write(JSON.stringify(payload))
    proc.stdin.end()
  }
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`job_service ${command} 失败(退出码 ${code}): ${err.trim().slice(0, 600)}`)
  return JSON.parse(out)
}

// ---------------------------------------------------------------------------
// tracker 读取（标准 CSV：引号/逗号/换行安全）
// ---------------------------------------------------------------------------

function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ""
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { current += '"'; i++ } else inQuotes = false
      } else current += ch
    } else if (ch === '"') inQuotes = true
    else if (ch === ",") { cells.push(current); current = "" }
    else current += ch
  }
  cells.push(current)
  return cells
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let field = ""
  let inQuotes = false
  let row: string[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += ch
    } else if (ch === '"') inQuotes = true
    else if (ch === ",") { row.push(field); field = "" }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = "" }
    else if (ch === "\r") { /* skip */ }
    else field += ch
  }
  if (field.length || row.length) { row.push(field); rows.push(row) }
  return rows
}

function readTrackerKeys(): Set<string> {
  const keys = new Set<string>()
  const file = new URL("../job_search_tracker.csv", import.meta.url)
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return keys
  }
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()))
  if (rows.length < 2) return keys
  const header = rows[0]!.map((s) => s.trim())
  const ci = header.indexOf("company")
  const ri = header.indexOf("role")
  if (ci < 0 || ri < 0) return keys
  for (const row of rows.slice(1)) {
    if (row.length <= Math.max(ci, ri)) continue
    keys.add(roleKey(row[ci], row[ri]))
  }
  return keys
}

// ---------------------------------------------------------------------------
// 确定性快速匹配（--auto-fit，默认开启；只升不降、绝不虚标）
// ---------------------------------------------------------------------------

const HIGH_TERMS = ["数据分析", "量化", "行业研究", "数据科学", "数据开发", "数据分析师", "商业分析", "行业分析师", "金融工程", "策略研究", "研究助理", "数据挖掘", "机器学习", "计量"]
const MEDIUM_TERMS = ["研究员", "研究", "策略", "风控", "金融", "咨询", "产业", "经济", "投资", "基金", "证券"]

function quickFit(title: string, company: string): "high" | "medium" | "unknown" {
  const t = title + " " + company
  if (HIGH_TERMS.some((k) => t.includes(k))) return "high"
  if (MEDIUM_TERMS.some((k) => t.includes(k))) return "medium"
  return "unknown"
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

interface Flags {
  write: boolean
  autoFit: boolean
  keywords: string[]
  location: string
  limit: number
  sources: ActivePortal[]
  companies?: string[]
  companyConfig?: string
  companyMaxPages?: number
  refreshDetails: boolean
}

const DEFAULT_KEYWORDS = ["数据分析", "量化", "行业研究", "商业分析"]
const DEFAULT_LOCATION = "上海"
const DEFAULT_LIMIT = 20
const DEFAULT_PORTALS = ["shixiseng", "tencent", "linkedin", "freehire", "hotjob"] as const
const ACTIVE_PORTALS = [...DEFAULT_PORTALS, "company"] as const
type ActivePortal = (typeof ACTIVE_PORTALS)[number]
const DETAIL_CHANNELS = new Set<string>(["tencent", "shixiseng", "linkedin", "freehire", "hotjob"])
// 每个岗位在当前会话中详情请求上限：plan 判定 + 租约去重后仍要防止异常循环。
const DETAIL_CONCURRENCY = 4

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    write: false, autoFit: true, keywords: DEFAULT_KEYWORDS, location: DEFAULT_LOCATION,
    limit: DEFAULT_LIMIT, sources: [...DEFAULT_PORTALS], refreshDetails: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === "--write") flags.write = true
    else if (a === "--no-auto-fit") flags.autoFit = false
    else if (a === "--refresh-details") flags.refreshDetails = true
    else if (a === "--keyword") flags.keywords = [argv[++i] ?? ""]
    else if (a === "--location") flags.location = argv[++i] ?? ""
    else if (a === "--limit") flags.limit = parseInt(argv[++i] ?? "0", 10) || DEFAULT_LIMIT
    else if (a === "--companies") {
      flags.companies = (argv[++i] ?? "").split(",").map(s => s.trim()).filter(Boolean)
      if (!flags.companies.length) throw new Error("--companies 不能为空")
    }
    else if (a === "--company-config") {
      flags.companyConfig = argv[++i]
      if (!flags.companyConfig || flags.companyConfig.startsWith("--")) throw new Error("--company-config 缺少路径")
    }
    else if (a === "--company-max-pages") flags.companyMaxPages = Number(argv[++i])
    else if (a === "--sources") {
      const requested = (argv[++i] ?? "").split(",").map((value) => value.trim()).filter(Boolean)
      const unknown = requested.filter((value) => !ACTIVE_PORTALS.includes(value as ActivePortal))
      if (!requested.length || unknown.length) {
        console.error(`--sources 只能包含: ${ACTIVE_PORTALS.join(",")}；收到: ${requested.join(",") || "空"}`)
        process.exit(1)
      }
      flags.sources = requested as ActivePortal[]
    }
    else if (a === "--help" || a === "-h") {
      console.log("sync_seen.ts [--sources shixiseng,tencent,linkedin,freehire,hotjob,company] [--keyword 关键词] [--location 城市] [--limit 20] [--companies deepseek,zhipu] [--company-config JSON路径] [--company-max-pages 3] [--refresh-details] [--write]；默认保留原五个来源，公司官网显式使用 --sources company")
      process.exit(0)
    } else {
      console.error(`未知参数: ${a}`)
      process.exit(1)
    }
  }
  if (flags.companyMaxPages !== undefined && (!Number.isSafeInteger(flags.companyMaxPages) || flags.companyMaxPages < 1 || flags.companyMaxPages > 10))
    throw new Error("--company-max-pages 必须是 1–10 的整数")
  if ((flags.companies || flags.companyConfig || flags.companyMaxPages !== undefined) && !flags.sources.includes("company"))
    throw new Error("公司配置参数需要同时指定 --sources company（可与原来源逗号组合）")
  return flags
}

interface PortalResult {
  id: string
  title: string
  company?: string | null
  location?: string | null
  date?: string | null
  deadline?: string | null
  url: string
  description?: string | null
  company_id?: string | null
}

function englishCity(location: string): string {
  const aliases: Record<string, string> = {
    "上海": "Shanghai", "深圳": "Shenzhen", "北京": "Beijing", "广州": "Guangzhou",
    "杭州": "Hangzhou", "成都": "Chengdu", "南京": "Nanjing", "武汉": "Wuhan",
  }
  return aliases[location.trim()] ?? location.trim()
}

async function fetchPortal(portal: ActivePortal, keyword: string, flags: Flags): Promise<{ results: PortalResult[]; meta?: { errors?: string[]; warnings?: string[]; runs?: unknown[]; output_truncated?: boolean; complete?: boolean } }> {
  if (portal === "company") {
    return fetchCompany({ query: keyword, location: flags.location, limit: flags.limit,
      companies: flags.companies, config: flags.companyConfig, maxPages: flags.companyMaxPages })
  }
  if (portal === "shixiseng") {
    return fetchShixiseng({ query: keyword, location: flags.location, page: 1, limit: flags.limit, format: "json" })
  }
  if (portal === "tencent") {
    return fetchTencent({ query: keyword, location: flags.location, page: 1, limit: flags.limit, format: "json" })
  }
  if (portal === "linkedin") {
    const city = englishCity(flags.location)
    return fetchLinkedin({
      query: keyword, location: city ? `${city}, China` : "China", jobage: 30,
      page: 1, limit: Math.min(flags.limit, 10), format: "json",
    })
  }
  if (portal === "hotjob") {
    return fetchHotjob({
      query: keyword, location: flags.location, page: 1, limit: flags.limit,
      format: "json", company: "德勤",
    })
  }
  return fetchFreehire({
    query: keyword, jobage: 30, page: 1, limit: flags.limit, format: "json",
    descriptionFormat: "text", includeDescription: false,
    regions: [], countries: [], cities: englishCity(flags.location) ? [englishCity(flags.location)] : [],
    seniority: [], category: [], skills: [], facets: {},
  })
}

const SOURCE_META: Record<ActivePortal, { mode: string; entryUrl: string }> = {
  company: { mode: "cli-company-api", entryUrl: "" },
  shixiseng: { mode: "cli-ssr", entryUrl: "https://www.shixiseng.com/interns" },
  tencent: { mode: "cli-api", entryUrl: "https://careers.tencent.com/search.html" },
  linkedin: { mode: "cli-public-pages", entryUrl: "https://www.linkedin.com/jobs/" },
  freehire: { mode: "cli-api", entryUrl: "https://freehire.me/jobs" },
  hotjob: { mode: "cli-api", entryUrl: "https://wecruit.hotjob.cn/SU64365a780dcad43c5ae82bab/pb/interns.html" },
}

export function roleKey(company: string | null | undefined, title: string): string {
  return `${(company ?? "").trim().toLowerCase()}|${title.trim().toLowerCase()}`
}

interface PlanItem extends Record<string, unknown> {
  provider: string
  tenant: string
  source_job_id: string
  url: string
  title: string
  company: string
  location: string
  date?: string | null
  deadline?: string | null
  jd_text?: string
  list_updated_at?: string
  action?: string
  plan_reason?: string
  job_id?: string
  detail_status?: "ok" | "failed" | null
  detail_error?: string
  salary_raw?: string
  days_per_week?: number
  months?: number
  degree?: string
  category?: string
  posted_date?: string
}

function tenantFor(portal: ActivePortal, r: PortalResult): string {
  if (portal === "company") return (r as unknown as { company_id?: string }).company_id || ""
  if (portal === "hotjob") return "SU64365a780dcad43c5ae82bab"
  return ""
}

async function fetchDetailFor(portal: ActivePortal, item: PlanItem): Promise<PlanItem> {
  try {
    if (portal === "tencent") {
      const d = await detailTencent({ id: item.source_job_id as string, format: "json" })
      return { ...item, jd_text: [d.introduction, d.description].filter(Boolean).join("\n\n") || d.description || "",
        salary_raw: item.salary_raw, category: d.category ?? undefined, detail_status: "ok",
        list_updated_at: d.date ?? item.list_updated_at }
    }
    if (portal === "shixiseng") {
      const d = await detailShixiseng({ id: item.source_job_id as string, format: "json" })
      return { ...item, jd_text: d.description ?? "", salary_raw: d.salary ?? undefined,
        days_per_week: d.daysPerWeek ?? undefined, months: d.months ?? undefined,
        degree: d.degree ?? undefined, deadline: d.deadline ?? item.deadline,
        detail_status: "ok" }
    }
    if (portal === "hotjob") {
      const d = await detailHotjob({ id: item.source_job_id as string, format: "json", company: "德勤" })
      return { ...item, jd_text: d.description ?? "", deadline: d.deadline ?? item.deadline,
        category: d.category ?? undefined, degree: d.education ?? undefined, detail_status: "ok" }
    }
    if (portal === "linkedin") {
      const d = await detailLinkedin({ id: item.source_job_id as string, format: "json" })
      return { ...item, jd_text: d.description ?? "", detail_status: "ok" }
    }
    if (portal === "freehire") {
      const d = await detailFreehire({ id: item.source_job_id as string, format: "json" })
      return { ...item, jd_text: d.description ?? "", salary_raw: d.salary ?? undefined,
        category: d.category ?? undefined, detail_status: "ok" }
    }
  } catch (error) {
    return { ...item, detail_status: "failed", detail_error: error instanceof Error ? error.message : String(error) }
  }
  return item
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return out
}

// 服务注入点（测试用）：默认 pythonService/抓取函数；覆盖后不触网、不写真实库。
export interface SyncServices {
  pythonService: typeof pythonService
  fetchPortal: typeof fetchPortal
  readTrackerKeys: typeof readTrackerKeys
}

export async function runSync(argv = process.argv.slice(2), overrides: Partial<SyncServices> = {}) {
  const services: SyncServices = {
    pythonService, fetchPortal, readTrackerKeys, ...overrides,
  }
  const flags = parseFlags(argv)
  const batchId = randomUUID()
  const startedAt = new Date().toISOString()
  const trackerKeys = await services.readTrackerKeys()

  // Phase 0：吸收 /rank 等外部对 seen_jobs.json 的编辑（目录是唯一权威）。
  let ingestInfo = { entries: 0, ranked: 0, expired: 0, missing_in_catalog: 0 }
  try {
    ingestInfo = await services.pythonService("ingest-seen", {}, [])
  } catch (error) {
    console.error(`（seen 编辑吸收失败：${error instanceof Error ? error.message : String(error)}）`)
  }

  const errors: string[] = []
  const portalSummaries: Array<{ portal: string; commit: any; newJobs: PlanItem[]; listRequests: number }> = []

  for (const portal of flags.sources) {
    const portalErrors: string[] = []
    const byKey = new Map<string, PortalResult>()
    let listRequests = 0
    for (const kw of flags.keywords) {
      try {
        const out = await services.fetchPortal(portal, kw, flags)
        listRequests += 1
        const meta = out.meta
        if (meta) {
          const notices = [...(meta.errors ?? []), ...(meta.warnings ?? [])].map(m => `${kw}: ${m}`)
          if (meta.output_truncated) notices.push(`${kw}: 达到输出条数上限，未导入全部匹配岗位（truncated）`)
          portalErrors.push(...notices)
        }
        for (const r of out.results) {
          if (!r.id || !r.url) continue
          const key = `${portal}:${r.id}`
          if (!byKey.has(key)) byKey.set(key, r)
        }
      } catch (e) {
        const message = `${portal} "${kw}": ${e instanceof Error ? e.message : String(e)}`
        portalErrors.push(message)
      }
    }

    const portalResults = [...byKey.values()]
    if (!portalResults.length && portalErrors.length) {
      console.error(`\n[${portal}] 抓取失败：${portalErrors[0]}`)
      errors.push(...portalErrors)
      continue
    }

    // Phase 2：plan（详情请求之前的两阶段判定）。
    const planItems: PlanItem[] = portalResults.map((r) => {
      const description = (r as unknown as { description?: string | null }).description ?? ""
      return {
        provider: portal,
        tenant: tenantFor(portal, r),
        source_job_id: r.id,
        url: r.url,
        title: r.title,
        company: r.company ?? "",
        location: r.location ?? "",
        date: r.date ?? null,
        deadline: r.deadline ?? null,
        posted_date: r.date ?? undefined,
        jd_text: description || undefined,
        list_updated_at: r.date ?? undefined,
      }
    })
    const planArgs = flags.refreshDetails ? ["--refresh-details"] : []
    if (!flags.write) planArgs.push("--no-claims") // 预览不落租约行
    const plan = await services.pythonService("plan", { items: planItems }, planArgs)
    const decisions = plan.decisions as PlanItem[]

    // Phase 3：详情抓取（仅 fetch_detail 候选；company 列表已含 JD 无独立详情接口）。
    const needDetail = decisions.filter((d) => d.action === "fetch_detail" && DETAIL_CHANNELS.has(portal))
    const detailed = await mapWithConcurrency(needDetail, DETAIL_CONCURRENCY, (d) => fetchDetailFor(portal, d))
    const detailByKey = new Map(detailed.map((d) => [d.job_id as string, d]))
    for (const d of detailed) {
      if (d.detail_status === "failed") {
        portalErrors.push(`${portal} 详情抓取失败 ${d.source_job_id}: ${d.detail_error}`)
      }
    }
    const commitItems = decisions.map((d) => {
      const withDetail = detailByKey.get(d.job_id as string)
      const item = withDetail ?? d
      if (d.action === "use_list" || d.action === "skip_unchanged") item.detail_status = null
      // tracker 排除语义保留在展示层：已在投递追踪表的公司+岗位不进入新增清单展示
      item.already_tracked = trackerKeys.has(roleKey(item.company, item.title))
      return item
    })

    const truncationSignals = portalErrors.filter((e) => e.includes("truncated"))
    const detailFailures = detailed.filter((d) => d.detail_status === "failed").length
    const status = portalErrors.length
      ? (commitItems.length ? (detailFailures >= commitItems.length ? "error" : "partial") : "error")
      : (commitItems.length ? "success" : "warning")

    const newJobs = commitItems.filter((d) => {
      const reason = String(d.plan_reason ?? "")
      return d.action === "fetch_detail" && reason.includes("新岗位")
        || d.action === "use_list" && reason.includes("新岗位")
    })

    if (flags.write) {
      // Phase 4：commit（事务式写入统一目录 + 来源运行历史 + seen 兼容视图再生）。
      const commit = await services.pythonService("commit", {
        run: {
          portal,
          status,
          mode: SOURCE_META[portal].mode,
          keyword: flags.keywords.join("、"),
          location: flags.location,
          entry_url: SOURCE_META[portal].entryUrl,
          list_requests: listRequests,
          truncated: truncationSignals.length > 0,
          partial: status === "partial",
          errors: portalErrors,
          started_at: startedAt,
          batch_id: batchId,
          message: portalErrors.length
            ? `${portalErrors.length} 项来源异常或覆盖不完整；已读取 ${commitItems.length} 条。`
            : commitItems.length
              ? `成功读取 ${commitItems.length} 条岗位。`
              : "来源返回 0 条岗位，请检查关键词、地点或站点状态。",
        },
        items: commitItems,
        claim_token: plan.claim_token,
      })
      portalSummaries.push({ portal, commit, newJobs, listRequests })
      console.log(`\n[${portal}] 已写入目录：读取 ${commitItems.length}，新增 ${commit.stats.added}，更新 ${commit.stats.updated}，未变化 ${commit.stats.unchanged}，详情请求 ${commit.stats.detail_requests}，缓存命中 ${commit.stats.detail_cache_hits}，失败 ${commit.stats.failures}，疑似重复 ${commit.stats.suspected_duplicates}`)
    } else {
      console.log(`\n[${portal}] 预览：读取 ${commitItems.length} 条；需要详情 ${decisions.filter(d => d.action === "fetch_detail").length} 条，列表含 JD ${decisions.filter(d => d.action === "use_list").length} 条，跳过 ${decisions.filter(d => d.action === "skip_unchanged").length} 条`)
    }

    for (const job of newJobs.slice(0, 50)) {
      const fit = flags.autoFit && portal !== "company" ? quickFit(job.title, job.company) : "unknown"
      console.log(`  + [${job.already_tracked ? "已在投递库" : fit}] ${portal} | ${job.company} - ${job.title}`)
      console.log(`    ${job.url}`)
    }
    if (portalErrors.length) {
      errors.push(...portalErrors)
    }
  }

  console.log(`\n扫描完成（批次 ${batchId.slice(0, 8)}，started ${startedAt}）：吸收 seen 编辑 ${ingestInfo.entries} 条（ranked ${ingestInfo.ranked}）`)
  if (errors.length) {
    console.log("\n来源异常或覆盖提醒（受限站点不自动重试）:")
    for (const e of errors) console.log(`  ! ${e}`)
  }
  if (!flags.write) {
    console.log("\n预览模式（未写盘）。加 --write 执行写入。")
  }
}

if (import.meta.main) {
  runSync().catch((e) => {
    console.error(`sync_seen 失败: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
