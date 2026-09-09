"""Grounded requirement comparisons and actual, versioned onepagecv PDFs."""
from __future__ import annotations

import copy
import os
import re
import shutil
import subprocess
from datetime import date
from pathlib import Path

from . import config, materials, model
from .consumer_profile import reject_sensitive, PDF_LOCK
from .consumer_store import ConsumerError, connect, digest, dumps, file_hash, stamp, uid

SKILL_TERMS = ["Python", "SQL", "Excel", "Power BI", "Tableau", "R语言", "Stata", "Java", "C++",
               "JavaScript", "TypeScript", "Linux", "Git", "机器学习", "深度学习", "数据分析", "数据清洗",
               "数据可视化", "统计", "计量", "行业研究", "财务分析", "产品分析", "用户研究", "用户调研",
               "项目管理", "英语", "AB测试", "A/B", "Figma", "Axure"]


def job_version(job: dict) -> str:
    facts = {k: job.get(k) for k in ["job_id", "company", "title", "jd_text", "days_per_week", "months", "deadline_date", "state"]}
    facts["sources"] = sorted((s.get("provider", ""), s.get("url", "")) for s in job.get("sources", []))
    return digest(facts)


def strings(value):
    if isinstance(value, str):
        if value.strip():
            yield value.strip()
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)


def has_term(text: str, term: str) -> bool:
    if re.fullmatch(r"[A-Za-z0-9 +/]+", term):
        return bool(re.search(r"(?<![a-z])" + re.escape(term) + r"(?![a-z])", text, re.I))
    return term.casefold() in text.casefold()


def assess(job: dict, profile: dict) -> dict:
    jd = str(job.get("jd_text") or "").strip()
    if len(jd) < 20:
        raise ConsumerError("还没有完整岗位正文，请先更新岗位信息再准备")
    if job.get("state") in {"closed", "expired"}:
        raise ConsumerError("来源已明确标记岗位关闭，不能开始新的申请")
    deadline = job.get("deadline_date") or ""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", deadline) and deadline < date.today().isoformat():
        raise ConsumerError("岗位公布的截止日期已过，请先核实岗位是否重新开放")
    facts = list(strings({k: profile.get(k) for k in ["education", "experience", "projects", "skills", "awards", "availability"]}))
    rows = []
    for term in SKILL_TERMS:
        if has_term(jd, term):
            evidence = next((fact for fact in facts if has_term(fact, term)), "")
            rows.append({"requirement": term, "verdict": "matched" if evidence else "unknown",
                         "evidence": evidence, "note": "已确认资料中有对应文字依据" if evidence else "资料中没有直接依据，请如实核对"})
    availability = profile.get("availability") or {}
    days = job.get("days_per_week")
    if not days:
        match = re.search(r"每周[^\n。；]{0,10}?([1-7一二三四五六七])\s*天", jd)
        if match:
            days = int(match[1]) if match[1].isdigit() else "一二三四五六七".index(match[1]) + 1
    for required, actual, label in [(days, availability.get("days_per_week"), "每周到岗天数"),
                                     (job.get("months"), availability.get("min_months"), "可实习月数")]:
        if required:
            known = str(actual or "").isdigit()
            rows.append({"requirement": f"{label}至少 {required}", "verdict": ("matched" if int(actual) >= int(required) else "mismatch") if known else "unknown",
                         "evidence": str(actual) if known else "未填写", "note": "按你保存的实际安排核对"})
    sentences = [s.strip(" -•●0123456789.、\t") for s in re.split(r"[\n；。]", jd) if s.strip()]
    unchecked = [s for s in sentences if not any(has_term(s, term) for term in SKILL_TERMS)][:30]
    matched = sum(r["verdict"] == "matched" for r in rows)
    return {"method": "confirmed-facts-v1", "label": "可以尝试" if matched else "条件需确认",
            "rows": rows, "other_requirements": unchecked,
            "summary": "按岗位正文对照已确认事实；未覆盖条件仍需你核对，不代表录用概率。",
            "profile_version": digest(profile), "job_version": job_version(job), "created_at": stamp()}


def tex(value) -> str:
    replacements = {"\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#",
                    "_": r"\_", "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}"}
    return "".join(replacements.get(c, c) for c in str(value or "").replace("\r", " ").replace("\n", " "))


def filename_for(profile: dict, job: dict, requested: str = "") -> str:
    if requested:
        reject_sensitive(requested)
        return materials.validate_upload_filename(requested, ".pdf")
    parts = [profile["identity"]["name"], job["company"], job["title"]]
    name = "-".join(re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", p).strip(" .")[:55] for p in parts) + ".pdf"
    return materials.validate_upload_filename(name, ".pdf")


def build_tex(profile: dict, job: dict, *, limit: int = 3, photo: bool = False) -> tuple[str, list[str]]:
    """Select complete factual entries; never synthesize employers, numbers or skills."""
    jd = str(job.get("jd_text") or "")
    terms = [s for s in SKILL_TERMS if has_term(jd, s)]
    rank = lambda value: sum(has_term(" ".join(strings(value)), term) for term in terms)
    lines = [r"\documentclass[10pt,a4paper]{article}", r"\usepackage{onepagecv}", r"\begin{document}"]
    identity = profile["identity"]
    contact = " | ".join(str(identity.get(k) or "") for k in ["phone", "email", "location"] if identity.get(k))
    header = r"\cvheaderphoto" if photo else r"\cvheader"
    lines.append(header + "{" + tex(identity["name"]) + "}{" + tex(contact) + "}" + ("{photo.png}" if photo else ""))
    lines.append(r"\begin{center}" + tex("求职意向：" + job["title"]) + r"\end{center}")
    intro = (profile.get("self_intro") or {}).get("zh_200") or ""
    if intro:
        lines.extend([r"\cvsection{个人介绍}", tex(intro)])
    omitted = []
    def items(values):
        if values:
            lines.extend([r"\begin{cvitems}", *[r"\item " + tex(v) for v in values], r"\end{cvitems}"])
    for key, heading, primary in [("education", "教育背景", "school"), ("projects", "项目经历", "name"), ("experience", "实习与工作经历", "company")]:
        rows = profile.get(key) or []
        rows = sorted(rows, key=rank, reverse=True) if key != "education" else rows
        selected = rows[:max(2, limit)]
        omitted.extend(str(row.get(primary) or heading) for row in rows[len(selected):])
        if not selected:
            continue
        lines.append(r"\cvsection{" + heading + "}")
        for row in selected:
            title = " · ".join(str(row.get(k) or "") for k in [primary, "major", "level", "role"] if row.get(k))
            dates = " - ".join(str(row.get(k) or "") for k in ["start", "end"] if row.get(k))
            lines.append(r"\cventryline{" + tex(title) + "}{" + tex(dates) + "}")
            details = row.get("bullets") or row.get("highlights") or str(row.get("description") or "").splitlines()
            details = [str(v).strip() for v in details if str(v).strip()]
            if key != "education":
                details.sort(key=rank, reverse=True)
            omitted.extend(details[limit:])
            items(details[:limit])
    awards = profile.get("awards") or []
    if awards:
        lines.append(r"\cvsection{获奖与荣誉}")
        items(list(strings(awards))[:limit])
    skills = profile.get("skills") or {}
    if any(skills.values()):
        lines.append(r"\cvsection{技能}")
        for key, label in [("programming", "编程"), ("software", "工具"), ("domain", "领域"), ("languages", "语言")]:
            values = list(strings(skills.get(key, [])))
            values.sort(key=rank, reverse=True)
            if values:
                lines.append(r"\cvskill{" + label + "}{" + tex("、".join(values)) + r"}\par")
    availability = profile.get("availability") or {}
    schedule = []
    for key, prefix, suffix in [("start_date", "最早到岗：", ""), ("days_per_week", "每周到岗：", " 天"), ("min_months", "可实习：", " 个月")]:
        if availability.get(key):
            schedule.append(prefix + str(availability[key]) + suffix)
    if schedule:
        lines.extend([r"\cvsection{到岗安排}", tex(" · ".join(schedule))])
    lines.append(r"\end{document}")
    return "\n".join(lines), omitted


def generate(job: dict, profile: dict, app_id: str, requested_name: str = "") -> dict:
    reject_sensitive(profile)
    engine = shutil.which("lualatex")
    style = config.WORKSPACE / "cv" / "onepagecv.sty"
    if not engine or not style.is_file():
        raise ConsumerError("缺少简历排版组件，请从启动自检查看修复方法")
    import pymupdf
    material_id = uid()
    folder = config.CV_DIR / "generated" / material_id
    folder.mkdir(parents=True, exist_ok=False)
    shutil.copy2(style, folder / "onepagecv.sty")
    # Only an existing, previously configured photo can be reused. No path from HTTP.
    photo_used = False
    if config.PROFILE_JSON.exists():
        raw_photo = (model.load_profile().get("identity") or {}).get("photo_path") or ""
        if raw_photo:
            candidate = Path(raw_photo)
            candidate = candidate if candidate.is_absolute() else config.WORKSPACE / candidate
            candidate = candidate.resolve()
            if candidate.is_file() and candidate.is_relative_to(config.WORKSPACE.resolve()) and candidate.suffix.lower() in {".jpg", ".jpeg", ".png"}:
                from PIL import Image
                with Image.open(candidate) as picture:
                    picture.convert("RGB").save(folder / "photo.png")
                photo_used = True
    source = folder / "resume.tex"
    env = {**os.environ, "openin_any": "p", "openout_any": "p"}
    validation = {}
    for limit in [3, 2, 1]:
        content, omitted = build_tex(profile, job, limit=limit, photo=photo_used)
        source.write_text(content, encoding="utf-8")
        command = [engine, "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error"]
        if "miktex" in engine.lower():
            command.append("--disable-installer")
        try:
            process = subprocess.run([*command, "resume.tex"], cwd=folder, env=env, capture_output=True, timeout=120)
        except subprocess.TimeoutExpired:
            raise ConsumerError("简历排版超时，资料已保存；请检查排版组件后重试") from None
        if process.returncode or not (folder / "resume.pdf").is_file():
            raise ConsumerError("简历排版未完成，资料已保留。请运行启动自检检查字体与排版组件")
        with PDF_LOCK, pymupdf.open(folder / "resume.pdf") as document:
            if len(document) != 1:
                continue
            text = document[0].get_text(sort=True)
            compact = re.sub(r"\s+", "", text)
            required = [str(profile["identity"].get(k) or "") for k in ["name", "phone", "email"]]
            if any(re.sub(r"\s+", "", value) not in compact for value in required if value) or "\ufffd" in text or re.search(r"\(cid:\d+\)", text):
                raise ConsumerError("简历文字提取检查未通过，请检查字体后重新生成")
            blocks = [b for b in document[0].get_text("blocks") if len(b) > 6 and b[6] == 0]
            bounds = document[0].rect
            if any(b[0] < 12 or b[1] < 8 or b[2] > bounds.width-12 or b[3] > bounds.height-8 for b in blocks):
                raise ConsumerError("简历内容超出页面安全边界，请精简资料后重试")
            document[0].get_pixmap(matrix=pymupdf.Matrix(1.5, 1.5)).save(folder / "preview.png")
            validation = {"pages": 1, "text_readable": True, "contact_preserved": True, "bounds_checked": True,
                          "template": materials.CURRENT_TEMPLATE, "omitted": omitted, "photo_used": photo_used}
        break
    if not validation:
        raise ConsumerError("内容超过一页，请精简重复经历后重新生成；当前材料不会用于上传")
    name = filename_for(profile, job, requested_name)
    output = folder / name
    if output != folder / "resume.pdf":
        shutil.copy2(folder / "resume.pdf", output)
        shutil.copy2(source, output.with_suffix(".tex"))
    materials.require_current_project_template(output)
    value = {"id": material_id, "application_id": app_id, "job_id": job["job_id"], "filename": name,
             "path": str(output.resolve()), "sha256": file_hash(output), "snapshot": copy.deepcopy(profile),
             "profile_version": digest(profile), "job_version": job_version(job), "created_at": stamp(),
             "validation": validation, "assessment": assess(job, profile),
             "adjustments": ["按岗位关键词优先展示有直接事实依据的项目、经历和技能", "保留选中经历的原始事实，不新增数字、机构或未掌握技能", "使用单页模板，删减条目可在详情中核对"]}
    with connect() as conn:
        conn.execute("INSERT INTO consumer_materials VALUES(?,?,?,?)", (material_id, app_id, job["job_id"], dumps(value)))
        conn.commit()
    return value
