"""统一岗位身份（R2）。

身份优先级（任务书 R2）：
1. 稳定的 ``provider + tenant + source_job_id``；
2. 已验证的 URL alias（同一 URL 规范化结果）；
3. 按站点规则规范化的岗位 URL；
4. 低置信度复合候选匹配（仅作疑似重复提示，绝不直接合并）。

规范化的站点规则是显式登记的：只有登记过的 provider 才会删减参数或
fragment（Moka 的 ``#/job/<id>`` 保留）。未登记 provider 只做
scheme/host 小写化，不删除任何 query/fragment，避免把决定身份的
参数误当跟踪参数全站清除。
"""
from __future__ import annotations

import hashlib
import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

TENANT_MISSING = "_"

# provider -> 决定身份的 query 参数白名单（保留顺序稳定）。空集合 = 删除全部 query。
_IDENTITY_QUERY_PARAMS: dict[str, tuple[str, ...]] = {
    "tencent": ("postId",),
    "shixiseng": (),
    "hotjob": ("postId", "postType"),
    "bytedance": ("job_id", "portal_type", "recruitment_type"),
    "xiaohongshu": (),
    "bilibili": (),
    "boss": (),
}

# fragment 是否参与身份（Moka 的 #/job/<id> 是岗位本体；其余登记 provider 删除）。
_FRAGMENT_IDENTITY_HOSTS = {"app.mokahr.com"}
# company-careers provider 需要按真实 hostname 判断，单独在规则里处理。

# 登记过的 provider（允许执行删减规则）。未登记的一律保守保留。
_RULED_PROVIDERS = {
    "tencent", "shixiseng", "hotjob", "bytedance", "xiaohongshu", "bilibili",
    "boss", "company",
}


def canonical_tenant(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text or TENANT_MISSING


def identity_key(provider: str, tenant: str | None, source_job_id: str) -> str:
    """稳定身份键。source_job_id 缺失时调用方必须改用 ``url:<normalized>``。"""
    return f"{(provider or '').strip().lower()}|{canonical_tenant(tenant)}|{(source_job_id or '').strip()}"


def job_id_from_key(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:20]


def _is_moka(url: urlsplit) -> bool:
    return url.netloc.lower().removeprefix("www.") == "app.mokahr.com"


# company provider（Moka/Greenhouse/Lever/Ashby/飞书/美团）与 Bun 端
# canonicalUrl 一致的跟踪参数规则；其余未登记 host 一律保守保留。
_COMPANY_TRACKING = re.compile(r"^(utm_|track$|source$|from$|ref$)", re.IGNORECASE)


def _company_normalize(parts: urlsplit) -> str:
    scheme = parts.scheme.lower() or "https"
    host = parts.netloc.lower()
    keep: list[tuple[str, str]] = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        if _is_moka(parts) and not _COMPANY_TRACKING.match(key):
            keep.append((key, value))
        elif not _is_moka(parts) and not _COMPANY_TRACKING.match(key):
            keep.append((key, value))
    keep.sort()
    query = urlencode(keep)
    fragment = parts.fragment
    m = re.match(r"^/?#/job/([^/?]+)", fragment) or re.match(r"^/job/([^/?]+)", fragment)
    if _is_moka(parts) and m:
        return urlunsplit((scheme, host, parts.path or "/", query, f"#/job/{m.group(1)}"))
    return urlunsplit((scheme, host, parts.path or "/", query, ""))


def normalize_url(url: str, provider: str = "") -> str:
    """按站点规则规范化岗位 URL；未登记 provider 保持保守（不删任何部分）。"""
    raw = (url or "").strip()
    if not raw:
        return ""
    parts = urlsplit(raw)
    scheme = parts.scheme.lower() or "https"
    host = parts.netloc.lower()
    if not host:
        return raw
    path = parts.path or "/"

    provider_key = (provider or "").strip().lower()
    if provider_key == "company":
        return _company_normalize(parts)

    if provider_key not in _RULED_PROVIDERS:
        return urlunsplit((scheme, host, path, parts.query, parts.fragment))

    allowed = _IDENTITY_QUERY_PARAMS.get(provider_key)
    if allowed is not None:
        keep = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k in allowed]
        query = urlencode(keep)
    else:
        query = parts.query

    # 登记过的中国站点 fragment 不参与身份；Moka 由 company 分支处理。
    return urlunsplit((scheme, host, path, query, ""))


def resolve_source_job_id(provider: str, source_job_id: str | None, url: str) -> str:
    """source_job_id 缺失时用规范化 URL 兜底；绝不把空 ID 合并成一条。"""
    sid = (source_job_id or "").strip()
    if sid:
        return sid
    return "url:" + normalize_url(url, provider)


def composite_fingerprint(company: str, title: str, location: str = "") -> str:
    """低置信度复合指纹：只用于“疑似重复”候选提示，不参与身份。"""
    def norm(value: str) -> str:
        return re.sub(r"\s+", "", (value or "").lower())
    return hashlib.sha256("|".join([norm(company), norm(title), norm(location)]).encode("utf-8")).hexdigest()[:20]
