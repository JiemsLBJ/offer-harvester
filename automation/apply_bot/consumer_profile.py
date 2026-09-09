"""Resume imports are drafts; only explicit confirmation updates shared facts."""
from __future__ import annotations

import base64
import copy
import io
import json
import re
import threading
import zipfile
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET

from . import config, model
from .consumer_store import ConsumerError, LOCK, atomic_json, connect, digest, dumps, stamp, uid

MAX_UPLOAD = 8 * 1024 * 1024
PDF_LOCK = threading.Lock()  # PyMuPDF documents must not be used concurrently across threads.
ID_NUMBER = re.compile(r"(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx](?!\d)")
GROUPS = {"identity", "education", "experience", "projects", "skills", "awards", "availability", "self_intro"}
IDENTITY_FIELDS = {"name", "phone", "email", "location", "current_status", "gender", "birthday", "hometown", "wechat", "linkedin", "github"}


def empty_profile() -> dict:
    return {"identity": {"name": "", "phone": "", "email": "", "location": ""}, "education": [],
            "experience": [], "projects": [], "skills": {"programming": [], "domain": [], "software": [], "languages": []},
            "awards": [], "availability": {"start_date": "", "days_per_week": "", "min_months": None, "cities": []},
            "self_intro": {"zh_200": ""}}


def reject_sensitive(value) -> None:
    text = dumps(value) if not isinstance(value, str) else value
    if ID_NUMBER.search(text):
        raise ConsumerError("内容含证件号码，请移除后再保存；证件号码不能存入资料或简历")
    if isinstance(value, dict):
        for key, item in value.items():
            if re.search(r"id.?card|identity.?number|身份证|证件号", key, re.I) and item not in (None, "", {}, False):
                raise ConsumerError("证件号码不能保存")
            reject_sensitive(item)
    elif isinstance(value, list):
        for item in value:
            reject_sensitive(item)


def current() -> dict:
    with LOCK:
        if not config.PROFILE_JSON.exists():
            raw = empty_profile()
        else:
            raw = model.load_profile()
        facts = {k: copy.deepcopy(raw.get(k, empty_profile().get(k))) for k in GROUPS}
        facts["identity"] = {k: v for k, v in (facts.get("identity") or {}).items() if k in IDENTITY_FIELDS}
        reject_sensitive(facts)
        prefs = raw.get("consumer_preferences") or {"stage": "实习", "field": "", "city": ""}
        missing = [label for key, label in [("name", "姓名"), ("phone", "联系电话"), ("email", "邮箱")]
                   if not (facts.get("identity") or {}).get(key)]
        if not any(isinstance(e, dict) and str(e.get("school") or "").strip() for e in (facts.get("education") or [])):
            missing.append("教育经历")
        return {"profile": facts, "version": digest(facts), "preferences": prefs,
                "exists": config.PROFILE_JSON.exists(), "missing": missing}


def _validate_profile(facts: dict) -> dict:
    if not isinstance(facts, dict) or set(facts) - GROUPS:
        raise ConsumerError("资料格式不正确")
    reject_sensitive(facts)
    if len(dumps(facts)) > 60_000:
        raise ConsumerError("资料内容过长，请精简重复内容")
    identity = facts.get("identity", {})
    if not isinstance(identity, dict) or set(identity) - IDENTITY_FIELDS:
        raise ConsumerError("联系方式字段不正确")
    for k, v in identity.items():
        if v is not None and (not isinstance(v, str) or len(v) > 500):
            raise ConsumerError("联系方式字段过长或格式不正确")
    if not str(identity.get("name") or "").strip():
        raise ConsumerError("请填写姓名")
    email = identity.get("email") or ""
    if email and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise ConsumerError("请检查邮箱格式")
    phone = identity.get("phone") or ""
    if phone and (not re.fullmatch(r"[+\d() -]{6,30}", phone) or len(re.sub(r"\D", "", phone)) < 6):
        raise ConsumerError("请检查联系电话格式")
    for group in ["education", "experience", "projects"]:
        rows = facts.get(group, [])
        if not isinstance(rows, list) or len(rows) > 30 or any(not isinstance(row, dict) for row in rows):
            raise ConsumerError("经历列表格式不正确")
        for row in rows:
            for field in ["school", "major", "level", "company", "name", "role", "start", "end", "description"]:
                if row.get(field) is not None and not isinstance(row[field], str):
                    raise ConsumerError("经历字段应为文字")
            for field in ["bullets", "highlights"]:
                if row.get(field) is not None and (not isinstance(row[field], list) or any(not isinstance(v, str) for v in row[field])):
                    raise ConsumerError("经历成果应为文字条目列表")
    if not isinstance(facts.get("skills", {}), dict) or not isinstance(facts.get("self_intro", {}), dict):
        raise ConsumerError("技能或个人介绍格式不正确")
    if any(not isinstance(v, str) for v in facts.get("self_intro", {}).values()) or not isinstance(facts.get("awards", []), list):
        raise ConsumerError("个人介绍应为文字，荣誉应为条目列表")
    availability = facts.get("availability") or {}
    if not isinstance(availability, dict):
        raise ConsumerError("到岗安排格式不正确")
    days = availability.get("days_per_week")
    if days not in (None, "") and (str(days) not in {str(i) for i in range(1, 8)}):
        raise ConsumerError("每周到岗天数应为 1–7 的整数")
    months = availability.get("min_months")
    if months not in (None, "") and (isinstance(months, bool) or not str(months).isdigit() or not 1 <= int(months) <= 36):
        raise ConsumerError("可实习月数应为 1–36 的整数")
    start = availability.get("start_date")
    if start and start != "立即":
        try:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start):
                raise ValueError
            date.fromisoformat(start)
        except (ValueError, TypeError):
            raise ConsumerError("最早到岗时间应为有效日期，或填写“立即”") from None
    return facts


def save(payload: dict) -> dict:
    if payload.get("confirmed") is not True:
        raise ConsumerError("请核对资料并确认保存")
    with LOCK:
        old = current()
        if payload.get("expected_version") != old["version"]:
            raise ConsumerError("资料已在其他页面更新，请刷新后重新核对", 409)
        facts = _validate_profile(payload.get("profile"))
        prefs = payload.get("preferences", old["preferences"])
        if not isinstance(prefs, dict) or set(prefs) - {"stage", "field", "city"} or any(not isinstance(v, str) or len(v) > 100 for v in prefs.values()):
            raise ConsumerError("求职偏好格式不正确")
        reject_sensitive(prefs)
        # Native supplemental facts already feed every portal through model.load_profile().
        # One atomic file replacement avoids split writes to independent profile stores.
        if not config.PROFILE_JSON.exists():
            atomic_json(config.PROFILE_JSON, {**empty_profile(), **facts, "consumer_preferences": prefs,
                                           "schema_version": "1.0.0", "source": "本机网页确认", "updated": stamp()})
        else:
            supplemental = json.loads(config.SUPPLEMENTAL_PROFILE_JSON.read_text(encoding="utf-8")) if config.SUPPLEMENTAL_PROFILE_JSON.exists() else {}
            backup = config.STATE_DIR / "consumer" / "profile_history" / (old["version"] + ".json")
            atomic_json(backup, old["profile"])
            fields = {**supplemental.get("fields", {}), **facts, "consumer_preferences": prefs}
            # Explicit new group values supersede older learned per-field overrides.
            values = {k: v for k, v in supplemental.get("values", {}).items() if k.split(".")[0] not in GROUPS}
            atomic_json(config.SUPPLEMENTAL_PROFILE_JSON, {**supplemental, "fields": fields, "values": values, "updated_at": stamp()})
        if digest(facts) != old["version"]:
            with connect() as conn:
                conn.execute("UPDATE consumer_reviews SET state='expired' WHERE state IN ('issued','reserved')")
                conn.commit()
        return current()


def extract_document(raw: bytes, suffix: str) -> str:
    if not raw or len(raw) > MAX_UPLOAD:
        raise ConsumerError("请选择不超过 8 MB 的 PDF 或 DOCX 简历", 413)
    if suffix == ".pdf":
        if not raw.startswith(b"%PDF-"):
            raise ConsumerError("文件内容不是有效 PDF")
        import pymupdf
        try:
            with PDF_LOCK, pymupdf.open(stream=raw, filetype="pdf") as document:
                if document.needs_pass or not 1 <= len(document) <= 20:
                    raise ConsumerError("请使用未加密且不超过 20 页的简历")
                text = "\n".join(page.get_text(sort=True) for page in document)
        except ConsumerError:
            raise
        except Exception:
            raise ConsumerError("PDF 无法读取，请换一个文件或手动填写") from None
    elif suffix == ".docx":
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                infos = archive.infolist()
                if len(infos) > 1500 or sum(i.file_size for i in infos) > 30 * 1024 * 1024:
                    raise ConsumerError("文件展开后过大，请换用精简版简历")
                parts = [i.filename for i in infos if re.fullmatch(r"word/(document|header\d+|footer\d+)\.xml", i.filename)]
                paragraphs = []
                for part in parts:
                    xml = archive.read(part)
                    if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
                        raise ConsumerError("文件含不支持的嵌入内容")
                    root = ET.fromstring(xml)
                    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
                    paragraphs.extend("".join(p.itertext()) for p in root.findall(".//w:p", ns))
                text = "\n".join(paragraphs)
        except ConsumerError:
            raise
        except Exception:
            raise ConsumerError("DOCX 无法读取，请换一个文件或手动填写") from None
    else:
        raise ConsumerError("目前支持 PDF 和 DOCX")
    if len(text.strip()) < 20:
        raise ConsumerError("没有读到可识别文字，可能是扫描件。请更换文字版简历或手动填写；文件未保存")
    if len(text) > 60_000:
        raise ConsumerError("简历文字过多，请使用精简版本")
    reject_sensitive(text)
    return text


def parse_draft(text: str) -> dict:
    """Conservative extraction with visible source lines; never silently confirmed."""
    draft = empty_profile()
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines() if line.strip()]
    email = re.search(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", text)
    phone = re.search(r"(?<!\d)(?:\+86[ -]?)?1[3-9]\d{9}(?!\d)", text)
    draft["identity"].update(email=email.group() if email else "", phone=phone.group() if phone else "")
    name = next((re.sub(r"^姓名[:： ]*", "", line) for line in lines[:6] if re.fullmatch(r"(?:姓名[:： ]*)?[\u4e00-\u9fff·]{2,6}", line) and not any(w in line for w in ["简历", "经历", "技能", "教育", "信息"])), "")
    draft["identity"]["name"] = name
    headings = {"education": r"教育(?:经历|背景)|Education", "experience": r"(?:工作|实习|实习与工作)(?:经历|经验)|Experience", "projects": r"项目(?:经历|经验)|Projects", "skills": r"(?:专业|个人)?技能|Skills", "awards": r"获奖(?:与荣誉|情况)?|荣誉|Awards", "availability": r"到岗安排|到岗时间", "self_intro": r"个人介绍|自我评价|自我介绍"}
    groups = {k: [] for k in headings}
    active = ""
    for line in lines:
        heading = next((k for k, pattern in headings.items() if len(line) < 28 and re.fullmatch(r"[\d一二三四五六七八九、. ]*(?:"+pattern+r")[ :：]*", line, re.I)), None)
        if heading:
            active = heading
        elif active:
            groups[active].append(line)
    for line in groups["education"]:
        school = re.search(r"[\u4e00-\u9fff]{2,16}(?:大学|学院)", line)
        if school:
            degree = next((v for v in ["博士", "硕士", "本科", "专科"] if v in line), "")
            dates = re.findall(r"(?:19|20)\d{2}(?:[./-]\d{1,2})?", line)
            draft["education"].append({"school": school.group(), "major": "", "level": degree, "degree": degree,
                                       "start": dates[0] if dates else "", "end": dates[1] if len(dates)>1 else "", "highlights": []})
    for key in ["experience", "projects"]:
        if groups[key]:
            first, *rest = groups[key]
            draft[key].append({("company" if key == "experience" else "name"): first, "role": "", "start": "", "end": "", "description": "\n".join(rest)})
    draft["skills"]["software"] = [s.strip() for line in groups["skills"] for s in re.split(r"[、，,；;]", line) if s.strip()]
    draft["awards"] = groups["awards"]
    draft["self_intro"]["zh_200"] = "\n".join(groups["self_intro"])
    return draft


def import_resume(payload: dict) -> dict:
    filename = str(payload.get("filename") or "")
    if Path(filename).name != filename or any(c in filename for c in '/\\\r\n\x00') or len(filename) > 200:
        raise ConsumerError("简历文件名不正确")
    reject_sensitive(filename)
    try:
        raw = base64.b64decode(payload.get("content_base64", ""), validate=True)
    except (ValueError, TypeError):
        raise ConsumerError("文件上传不完整，请重新选择") from None
    text = extract_document(raw, Path(filename).suffix.lower())
    item_id = uid()
    folder = config.STATE_DIR / "consumer" / "imports" / item_id
    folder.mkdir(parents=True, exist_ok=False)
    target = folder / ("original" + Path(filename).suffix.lower())
    target.write_bytes(raw)
    value = {"id": item_id, "filename": filename, "path": str(target), "text": text,
             "draft": parse_draft(text), "created_at": stamp(), "status": "needs_confirmation",
             "warnings": ["识别内容尚未写入资料，请逐项核对；空白和未识别项可以手动补充", "当前采用本机文字分组识别，多段经历可能合并在一起；请对照原文拆分，并核对学校、公司、角色和日期"]}
    with connect() as conn:
        conn.execute("INSERT INTO consumer_imports VALUES(?,?)", (item_id, dumps(value)))
        conn.commit()
    return {k: v for k, v in value.items() if k != "path"}
