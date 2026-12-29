#!/usr/bin/env python3
"""
Daily Watch Brief Generator
Fetches watch & microbrand RSS feeds, filters candidates, calls Gemini API
to curate a Korean watch newsletter issue + Pick of the Day, and writes
structured JSON files under docs/data/ for the static archive web app.
"""

from __future__ import annotations

import argparse
import base64
import calendar
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import feedparser
import requests
from bs4 import BeautifulSoup

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / "scripts"
DATA_DIR = ROOT_DIR / "docs" / "data"
ISSUES_DIR = DATA_DIR / "issues"
SOURCES_FILE = SCRIPTS_DIR / "sources.json"
PREFERENCES_FILE = SCRIPTS_DIR / "preferences.md"
INDEX_FILE = DATA_DIR / "index.json"
HISTORY_FILE = DATA_DIR / "history.json"

KST = timezone(timedelta(hours=9))
DAY_NAMES_KO = ["월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일"]

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36 WatchBriefBot/1.0"
)

DEFAULT_MODELS = [
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
    "gemini-3-flash-preview",
    "gemini-2.5-flash",
]


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def clean_html_text(raw_html: str, max_len: int = 550) -> str:
    if not raw_html:
        return ""
    soup = BeautifulSoup(raw_html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True)).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def is_valid_image_url(url: str) -> bool:
    if not url or not url.startswith(("http://", "https://")):
        return False
    lower = url.lower()
    skip_tokens = ("gravatar", "pixel", "tracking", "1x1", "spacer", "logo", ".svg", "avatar", "icon-")
    return not any(tok in lower for tok in skip_tokens)


ROUNDUP_PATTERN = re.compile(
    r"\b(best\s+.+\s+of|top\s+\d+|recap|roundup|round-up|year\s+in\s+review|most[- ]worn|favorite\s+.+\s+watches|buying\s+guide|gift\s+guide|watches\s+we\s+loved|podcast|weekly\s+podcast)\b",
    re.IGNORECASE,
)


def is_roundup_article(title: str, url: str) -> bool:
    return bool(ROUNDUP_PATTERN.search(f"{title} {url}"))


def fetch_article_details(page_url: str) -> tuple[str, str, list[dict[str, str]]]:
    """Fetch og:image, clean article body text (with specs/prices), and in-article watch images."""
    if not page_url:
        return "", "", []
    try:
        resp = requests.get(
            page_url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
            timeout=9,
        )
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text[:300000], "html.parser")

        og_image = ""
        for attr_name, attr_val in (
            ("property", "og:image"),
            ("name", "twitter:image"),
            ("property", "og:image:secure_url"),
        ):
            tag = soup.find("meta", attrs={attr_name: attr_val})
            if tag and tag.get("content"):
                candidate = tag["content"].strip()
                if is_valid_image_url(candidate):
                    og_image = candidate
                    break

        for noisy in soup(["script", "style", "noscript", "nav", "footer", "header", "aside", "form"]):
            noisy.decompose()

        container = soup.find("article") or soup.find("main") or soup.body
        if not container:
            return og_image, "", []

        # Collect in-article images with alt/caption metadata for accurate brand/model photo matching
        article_images: list[dict[str, str]] = []
        seen_img_urls: set[str] = set()
        for img in container.find_all("img"):
            src = ""
            for attr in ("src", "data-src", "data-lazy-src", "data-original"):
                val = (img.get(attr) or "").strip()
                if is_valid_image_url(val):
                    src = val
                    break
            if not src or src in seen_img_urls:
                continue
            seen_img_urls.add(src)
            alt = (img.get("alt") or img.get("title") or "").strip()
            article_images.append({"url": src, "alt": alt})
            if len(article_images) >= 40:
                break

        paragraphs = [
            re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
            for el in container.find_all(["p", "li", "tr"])
        ]
        paragraphs = [p for p in paragraphs if len(p) >= 18]
        if not paragraphs:
            return og_image, "", article_images

        # Keep intro paragraphs + tail paragraphs (where Pricing & Availability usually live) + spec paragraphs
        spec_pattern = re.compile(
            r"(\$|€|£|CHF|USD|EUR|price|pricing|retail|availab|\b\d{2}(?:\.\d)?\s?mm\b|lug[- ]to[- ]lug|caliber|calibre|movement|power reserve|water[- ]resistan|\b\d{2,3}\s?m\b|\b\d{1,2}\s?atm\b|\b\d{1,2}\s?bar\b)",
            re.IGNORECASE,
        )
        selected: list[str] = []
        seen_p: set[str] = set()
        for p in paragraphs[:5]:
            if p not in seen_p:
                selected.append(p)
                seen_p.add(p)
        for p in paragraphs[-4:]:
            if p not in seen_p:
                selected.append(p)
                seen_p.add(p)
        for p in paragraphs[5:-4] if len(paragraphs) > 9 else []:
            if spec_pattern.search(p) and p not in seen_p:
                selected.append(p)
                seen_p.add(p)
            if sum(len(x) for x in selected) >= 2600:
                break

        joined = " ".join(selected)
        if len(joined) > 2600:
            joined = joined[:2599].rstrip() + "…"
        return og_image, joined, article_images
    except Exception:
        return "", "", []


def enrich_candidates_with_article_specs(candidates: list[dict[str, Any]], max_fetch: int = 24) -> None:
    """Concurrently fetch full spec snippets, high-res og:images, and in-article images."""
    targets = candidates[:max_fetch]
    if not targets:
        return
    print(f"[INFO] Enriching {len(targets)} candidate articles with full specs & images...")
    enriched_count = 0
    with ThreadPoolExecutor(max_workers=6) as pool:
        future_map = {pool.submit(fetch_article_details, c["url"]): c for c in targets}
        for future in as_completed(future_map):
            cand = future_map[future]
            try:
                og_img, body_text, article_imgs = future.result()
                if og_img:
                    cand["image_url"] = og_img
                if article_imgs:
                    cand["article_images"] = article_imgs
                if body_text and len(body_text) > len(cand.get("summary", "")):
                    cand["summary"] = body_text
                    enriched_count += 1
            except Exception:
                continue
    print(f"[INFO] Enriched {enriched_count}/{len(targets)} articles with full spec text")


def _extract_watch_tokens(brand: str, model: str) -> tuple[list[str], list[str]]:
    stop = {"watch", "watches", "edition", "limited", "automatic", "mechanical", "chronometer", "new", "the", "and", "with", "for", "mm"}
    brand_toks = [t for t in re.findall(r"[a-z0-9]{2,}", (brand or "").lower()) if t not in stop]
    model_toks = [t for t in re.findall(r"[a-z0-9]{2,}", (model or "").lower()) if t not in stop]
    return brand_toks, model_toks


def _score_image_for_watch(img_url: str, alt_text: str, brand_toks: list[str], model_toks: list[str]) -> int:
    hay = f"{img_url} {alt_text}".lower()
    score = 0
    for t in brand_toks:
        if t in hay:
            score += 4
    for t in model_toks:
        if t in hay:
            score += 2
    return score


SUPPORTED_VISION_MIMES = {"image/jpeg", "image/png", "image/webp"}


def download_image_for_vision(url: str) -> tuple[str, str] | None:
    """Download an image (no Referer) and return (mime_type, base64_data) if Vision-compatible."""
    if not is_valid_image_url(url):
        return None
    try:
        resp = requests.get(
            url,
            headers={"User-Agent": USER_AGENT},
            timeout=8,
            stream=True,
        )
        resp.raise_for_status()
        raw_ct = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if raw_ct == "image/jpg":
            raw_ct = "image/jpeg"
        if raw_ct not in SUPPORTED_VISION_MIMES:
            return None
        chunks = []
        total = 0
        for chunk in resp.iter_content(chunk_size=32768):
            if not chunk:
                continue
            chunks.append(chunk)
            total += len(chunk)
            if total > 2_500_000:
                return None
        data = b"".join(chunks)
        if len(data) < 2000:
            return None
        return raw_ct, base64.b64encode(data).decode("ascii")
    except Exception:
        return None


def verify_and_match_images(
    curated: dict[str, Any],
    candidates: list[dict[str, Any]],
    api_key: str = "",
    gemini_endpoint: str = "",
) -> None:
    """
    2-Stage Hybrid Image Verification:
    Stage 1: Score & rank in-article images by URL filename + alt text.
    Stage 2: Batch-verify hero Pick + roundup/uncertain images using Gemini Vision
             (inspecting actual dial logo & watch design) in a single multimodal call.
    """
    by_url = {normalize_url(c["url"]): c for c in candidates}
    items: list[tuple[bool, dict[str, Any]]] = []
    if isinstance(curated.get("pick_of_the_day"), dict):
        items.append((True, curated["pick_of_the_day"]))
    for rel in curated.get("releases") or []:
        if isinstance(rel, dict):
            items.append((False, rel))

    vision_tasks: list[dict[str, Any]] = []

    for idx, (is_pick, item) in enumerate(items):
        src_url = item.get("source_url", "")
        cand = by_url.get(normalize_url(src_url))
        brand = item.get("brand", "")
        model = item.get("model", "")
        is_roundup = bool(cand.get("is_roundup")) if cand else False
        brand_toks, model_toks = _extract_watch_tokens(brand, model)

        article_imgs: list[dict[str, str]] = (cand.get("article_images") if cand else None) or []
        if not article_imgs and src_url:
            og_img, _, fetched_imgs = fetch_article_details(src_url)
            article_imgs = fetched_imgs
            if not is_valid_image_url(item.get("image_url", "")) and og_img:
                item["image_url"] = og_img

        # Build deduplicated candidate pool (article images + current image_url)
        pool_map: dict[str, str] = {}
        cur_img = item.get("image_url", "")
        if is_valid_image_url(cur_img):
            pool_map[cur_img] = ""
        for img_entry in article_imgs:
            u = img_entry.get("url", "")
            if is_valid_image_url(u) and u not in pool_map:
                pool_map[u] = img_entry.get("alt", "")

        scored = sorted(
            [
                (
                    _score_image_for_watch(u, alt, brand_toks, model_toks),
                    u,
                )
                for u, alt in pool_map.items()
            ],
            key=lambda x: x[0],
            reverse=True,
        )

        # Stage 1 immediate best filename match
        if scored:
            top_score, top_url = scored[0]
            cur_score = _score_image_for_watch(cur_img, "", brand_toks, model_toks) if cur_img else -1
            if top_score >= 4 and top_score > cur_score:
                print(f"[IMG-STAGE1] Filename matched {brand} {model} (score {cur_score} -> {top_score})")
                item["image_url"] = top_url
            elif not is_valid_image_url(cur_img):
                item["image_url"] = top_url

        # Decide whether to send to Stage 2 Vision verification:
        # Always verify Pick of the Day, any roundup item, or any item with weak filename score (< 4)
        top_score_now = scored[0][0] if scored else 0
        needs_vision = bool(api_key and gemini_endpoint) and (
            is_pick or is_roundup or top_score_now < 4
        )
        if needs_vision and scored:
            # Up to 3 top candidate images (include current image + highest-scored article images)
            cand_urls: list[str] = []
            for _, u in scored:
                if u not in cand_urls:
                    cand_urls.append(u)
                if len(cand_urls) >= 3:
                    break
            vision_tasks.append(
                {
                    "watch_id": idx,
                    "item": item,
                    "brand": brand,
                    "model": model,
                    "is_roundup": is_roundup,
                    "cand_urls": cand_urls,
                }
            )
        elif is_roundup and top_score_now == 0:
            print(f"[IMG-WARN] Clearing unmatched roundup hero photo for {brand} {model}")
            item["image_url"] = ""

    if not vision_tasks:
        return

    # Stage 2: Concurrently download candidate images for Vision check
    all_urls = list({u for task in vision_tasks for u in task["cand_urls"]})
    downloaded: dict[str, tuple[str, str]] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        fmap = {pool.submit(download_image_for_vision, u): u for u in all_urls}
        for fut in as_completed(fmap):
            u = fmap[fut]
            res = fut.result()
            if res:
                downloaded[u] = res

    parts: list[dict[str, Any]] = [
        {
            "text": (
                "You are a watch photo verification expert. For each watch listed below, "
                "inspect the provided candidate photo(s) carefully — check the dial brand logo, "
                "case shape, bezel, numerals, and complications.\n"
                "Choose the SINGLE best candidate code (e.g., '0A', '0B') that actually shows "
                "that exact watch brand and model (single watch photo preferred over collage/podcast banners).\n"
                "If NONE of the candidates show that brand/model (for example, the photo shows a different watch brand "
                "like Hamilton when the target is Tudor, or it is a podcast/logo banner), return 'none'.\n"
                "Return ONLY pure JSON matching this schema:\n"
                '{"results": [{"watch_id": 0, "best_candidate": "0A" or "none", "reason": "short reason"}]}'
            )
        }
    ]

    code_to_url: dict[str, str] = {}
    active_task_ids: set[int] = set()
    for task in vision_tasks:
        wid = task["watch_id"]
        valid_cands = [u for u in task["cand_urls"] if u in downloaded]
        if not valid_cands:
            continue
        active_task_ids.add(wid)
        parts.append(
            {
                "text": (
                    f"\n--- Watch #{wid}: Brand='{task['brand']}', Model='{task['model']}' "
                    f"(from {'multi-watch roundup' if task['is_roundup'] else 'single-watch article'}) ---"
                )
            }
        )
        for c_idx, u in enumerate(valid_cands):
            code = f"{wid}{chr(65 + c_idx)}"
            code_to_url[code] = u
            mime, b64 = downloaded[u]
            parts.append({"text": f"Candidate {code}:"})
            parts.append({"inline_data": {"mime_type": mime, "data": b64}})

    if not active_task_ids:
        return

    print(f"[INFO] Running Stage 2 Gemini Vision photo check for {len(active_task_ids)} watch(es) ({len(code_to_url)} image(s))...")
    try:
        resp = requests.post(
            gemini_endpoint,
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            json={
                "contents": [{"parts": parts}],
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json",
                },
            },
            timeout=60,
        )
        if not resp.ok:
            print(f"[WARN] Vision verification HTTP {resp.status_code}: {resp.text[:200]}", file=sys.stderr)
            return
        vdata = resp.json()
        vparts = vdata["candidates"][0]["content"]["parts"]
        text_chunks = [p.get("text", "") for p in vparts if not p.get("thought") and p.get("text")]
        vtext = ("".join(text_chunks) or vparts[-1].get("text", "")).strip()
        vtext = re.sub(r"^```(?:json)?\s*", "", vtext)
        vtext = re.sub(r"\s*```$", "", vtext)
        parsed = json.loads(vtext)

        task_by_id = {t["watch_id"]: t for t in vision_tasks}
        for row in parsed.get("results", []):
            wid = row.get("watch_id")
            chosen = str(row.get("best_candidate", "")).strip()
            reason = str(row.get("reason", "")).strip()
            task = task_by_id.get(wid)
            if not task:
                continue
            item = task["item"]
            if chosen.lower() == "none":
                print(f"[IMG-VISION] Rejected mismatched photo for {task['brand']} {task['model']}: {reason}")
                item["image_url"] = ""
            elif chosen in code_to_url:
                item["image_url"] = code_to_url[chosen]
                print(f"[IMG-VISION] Verified {task['brand']} {task['model']} -> {chosen} ({reason})")
    except Exception as exc:
        print(f"[WARN] Vision verification skipped due to error: {exc}", file=sys.stderr)


def extract_image_url(entry: Any) -> str:
    # 1. media:content / media:thumbnail
    for field in ("media_content", "media_thumbnail"):
        items = entry.get(field) or []
        for item in items:
            url = item.get("url", "")
            if is_valid_image_url(url):
                return url

    # 2. enclosures / links with image type
    for link in entry.get("links") or []:
        if str(link.get("type", "")).startswith("image/"):
            href = link.get("href", "")
            if is_valid_image_url(href):
                return href

    # 3. <img> inside content or summary HTML
    html_blobs = []
    for content_item in entry.get("content") or []:
        html_blobs.append(content_item.get("value", ""))
    html_blobs.append(entry.get("summary", ""))

    for blob in html_blobs:
        if not blob or "<img" not in blob:
            continue
        soup = BeautifulSoup(blob, "html.parser")
        for img in soup.find_all("img"):
            for attr in ("src", "data-src", "data-lazy-src"):
                candidate = (img.get(attr) or "").strip()
                if is_valid_image_url(candidate):
                    return candidate
    return ""


def parse_entry_datetime(entry: Any) -> datetime | None:
    for key in ("published_parsed", "updated_parsed"):
        parsed = entry.get(key)
        if parsed:
            try:
                ts = calendar.timegm(parsed)
                return datetime.fromtimestamp(ts, tz=timezone.utc)
            except Exception:
                continue
    return None


def normalize_url(url: str) -> str:
    if not url:
        return ""
    parsed = urlparse(url.strip())
    clean_path = parsed.path.rstrip("/")
    return f"{parsed.scheme}://{parsed.netloc}{clean_path}".lower()


def normalize_model_key(brand: str, model: str) -> str:
    raw = f"{brand} {model}".lower()
    return re.sub(r"[^a-z0-9가-힣]+", "", raw)


def fetch_feed_articles(
    sources: list[dict[str, Any]],
    lookback_hours: int,
    seen_urls: set[str],
) -> tuple[list[dict[str, Any]], int]:
    now_utc = datetime.now(timezone.utc)
    cutoff = now_utc - timedelta(hours=lookback_hours)
    fallback_cutoff = now_utc - timedelta(hours=max(lookback_hours * 2, 96))

    primary_articles: list[dict[str, Any]] = []
    fallback_articles: list[dict[str, Any]] = []
    ok_sources = 0

    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"})

    for source in sources:
        name = source["name"]
        url = source["url"]
        tier = source.get("tier", "major")
        try:
            resp = session.get(url, timeout=18)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.content)
            entries = parsed.entries or []
            if not entries:
                print(f"[WARN] {name}: 0 entries returned", file=sys.stderr)
                continue
            ok_sources += 1
            print(f"[OK] {name} ({tier}): {len(entries)} entries fetched")
        except Exception as exc:
            print(f"[WARN] Failed to fetch {name} ({url}): {exc}", file=sys.stderr)
            continue

        for entry in entries[:25]:
            link = (entry.get("link") or "").strip()
            title = clean_html_text(entry.get("title") or "", max_len=200)
            if not link or not title:
                continue

            norm_link = normalize_url(link)
            if norm_link in seen_urls:
                continue

            published_dt = parse_entry_datetime(entry)
            if published_dt and published_dt < fallback_cutoff:
                continue

            summary_raw = ""
            if entry.get("content"):
                summary_raw = entry["content"][0].get("value", "")
            if not summary_raw:
                summary_raw = entry.get("summary", "") or entry.get("description", "")

            article = {
                "title": title,
                "url": link,
                "source_name": name,
                "tier": tier,
                "is_roundup": is_roundup_article(title, link),
                "published_kst": (
                    published_dt.astimezone(KST).strftime("%Y-%m-%d %H:%M")
                    if published_dt
                    else "최근"
                ),
                "published_ts": published_dt.timestamp() if published_dt else now_utc.timestamp(),
                "summary": clean_html_text(summary_raw, max_len=650),
                "image_url": extract_image_url(entry),
            }

            if published_dt is None or published_dt >= cutoff:
                primary_articles.append(article)
            else:
                fallback_articles.append(article)

    # Deduplicate by normalized URL across feeds
    def dedup(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        seen: set[str] = set()
        out: list[dict[str, Any]] = []
        for item in sorted(items, key=lambda x: x["published_ts"], reverse=True):
            key = normalize_url(item["url"])
            if key not in seen:
                seen.add(key)
                out.append(item)
        return out

    primary = dedup(primary_articles)
    fallback = dedup(fallback_articles)

    # Ensure balanced coverage (at least 18 candidates if available)
    combined = primary
    if len(combined) < 18:
        existing_keys = {normalize_url(a["url"]) for a in combined}
        for item in fallback:
            if normalize_url(item["url"]) not in existing_keys:
                combined.append(item)
            if len(combined) >= 28:
                break

    # Prioritize balanced mix of microbrand and major sources, max 45 candidates
    micros = [a for a in combined if a["tier"] == "microbrand"][:22]
    majors = [a for a in combined if a["tier"] != "microbrand"][:23]
    final_list = sorted(micros + majors, key=lambda x: x["published_ts"], reverse=True)
    return final_list, ok_sources


def build_gemini_prompt(
    today_kst: datetime,
    preferences_text: str,
    recent_picks: list[str],
    candidates: list[dict[str, Any]],
) -> str:
    date_str = today_kst.strftime("%Y-%m-%d")
    day_ko = DAY_NAMES_KO[today_kst.weekday()]
    recent_picks_block = "\n".join(f"- {p}" for p in recent_picks[-45:]) or "- (아직 없음)"

    compact_candidates = [
        {
            "id": idx + 1,
            "source_name": c["source_name"],
            "tier": c["tier"],
            "is_roundup": bool(c.get("is_roundup", False)),
            "published_kst": c["published_kst"],
            "title": c["title"],
            "url": c["url"],
            "image_url": c["image_url"],
            "summary": c["summary"],
        }
        for idx, c in enumerate(candidates)
    ]

    return f"""당신은 시계 애호가를 위한 개인 데일리 시계 브리핑 에디터입니다.
오늘은 {date_str} ({day_ko})입니다.

아래 [독자 취향 프로필]과 [최근 이미 추천한 시계 목록]을 기준으로, [수집된 기사 후보]에서 오늘 볼 만한 시계 신제품/주요 리뷰와 '오늘의 추천 시계 1개'를 선별해 주세요.

[독자 취향 프로필]
{preferences_text}

[최근 이미 추천한 시계 목록 (중복 추천 절대 금지)]
{recent_picks_block}

[큐레이션 핵심 규칙]
1. 반드시 [수집된 기사 후보]에 실제로 존재하는 시계/기사만 사용하세요. 없는 모델이나 URL을 지어내지 마세요.
2. 정통 파일럿 워치(Flieger Type A/B 등)는 신제품 목록과 오늘의 추천에서 제외하세요.
3. 예산 1,000만 원 이하, 케이스 직경 41mm 이하(쿠션 케이스 등 특수·아이코닉 모델은 최대 43mm) 기준을 엄격히 적용하세요.
   - 단일 모델 기사든 모음/결산 기사든 상관없이, 독자 취향(익스플로러 감성, 실용적 비율, 완성도)과 예산·사이즈 기준에 가장 잘 맞고 실제 스펙이 확인되는 최고의 시계 1개를 자유롭게 `'pick_of_the_day'`로 선정하세요. (단, 팟캐스트 예고 글처럼 시계 자체 리뷰가 없는 잡담 기사는 피하세요.)
   - `'releases'` 역시 단일 신제품 기사와 모음 기사 속 숨은 보석 모델을 폭넓게 아울러 선별하세요. (사진 매칭은 후속 비전 검증 단계에서 자동으로 정밀 매칭됩니다.)
4. 'releases'에는 총 4~7개 모델을 선별하되, **마이크로브랜드(`is_microbrand: true`)가 최소 2개 이상** 포함되도록 균형을 맞추세요.
5. `pick_of_the_day`에 선정된 모델은 `releases` 목록에 중복으로 넣지 마세요.
6. **문체 규칙 (중요!)**:
   - AI가 쓴 티가 나는 상투적인 표현("따뜻한 모닝 커피와 함께", "~의 정수", "~를 선사합니다", "눈길을 사로잡고 있습니다", "빛나는 약진", "완벽히 충족합니다")을 절대 쓰지 마세요.
   - 실제 한국 시계 매니아·전문 에디터가 동료에게 담백하게 공유하는 톤으로, **구체적인 스펙·가격·디자인 변화·실착 포인트** 위주로 간결하고 밀도 있게 작성하세요.
   - `headline`은 과장 없이 오늘 핵심 키워드만 담백하게 25자 이내로 쓰세요.
   - `editorial_note`는 인사치레 없이 오늘 소식의 흐름만 1~2문장으로 짧게 정리하세요.
7. 원문 본문에 가격·직경·러그투러그·무브먼트·방수 수치가 있으면 반드시 정확히 추출하고, 원화 환산가(예: `약 145만 원`, USD 1달러≈1,400원 / EUR 1유로≈1,500원 / CHF 1프랑≈1,600원 기준)를 함께 표기하세요. 본문에 정말 없는 항목만 `"미공개"`로 적으세요.
8. `source_url`과 `image_url`은 후보 JSON에 있는 값을 토씨 하나 바꾸지 말고 그대로 복사하세요.
9. 응답은 반드시 아래 스키마의 순수 JSON 객체 하나만 반환하세요.

{{
  "headline": "담백하고 핵심적인 한국어 헤드라인 (25자 이내)",
  "editorial_note": "인사치레 없이 오늘 시계 신제품 흐름을 1~2문장으로 간결하게 요약",
  "pick_of_the_day": {{
    "brand": "브랜드명",
    "model": "모델명",
    "is_microbrand": true,
    "genre": "툴/필드 | 다이버 | 크로노그래프 | 스포츠스틸 | 드레스 | GMT | 밀리터리 중 택1",
    "price_original": "원문 가격 (예: $795 또는 €1,250, 없으면 '미공개')",
    "price_krw_est": "예상 한화 가격 (예: 약 110만 원, 없으면 '미공개')",
    "case_size": "직경/러그투러그 (예: 39mm · L2L 46.5mm)",
    "movement": "무브먼트 (예: Miyota 9039 오토매틱)",
    "water_resistance": "방수 (예: 150m)",
    "why_picked": "과장 없이 스펙·비율·실용성 관점에서 왜 이 시계를 골랐는지 2~3문장으로 담백하게 설명",
    "pros": ["구체적 장점 1", "구체적 장점 2"],
    "cons": ["현실적인 아쉬운 점 또는 구매 시 체크포인트 1~2개"],
    "image_url": "후보의 image_url 그대로",
    "source_name": "후보의 source_name 그대로",
    "source_url": "후보의 url 그대로"
  }},
  "releases": [
    {{
      "brand": "브랜드명",
      "model": "모델명",
      "is_microbrand": false,
      "genre": "다이버",
      "price_original": "$2,400",
      "price_krw_est": "약 336만 원",
      "case_size": "39.5mm",
      "movement": "Sellita SW200-1",
      "summary_ko": "핵심 변화와 디자인·스펙 포인트를 군더더기 없이 2문장으로 정리",
      "highlight": "핵심 포인트 한 줄 (22자 이내)",
      "image_url": "후보의 image_url 그대로",
      "source_name": "후보의 source_name 그대로",
      "source_url": "후보의 url 그대로"
    }}
  ]
}}

[수집된 기사 후보]
{json.dumps(compact_candidates, ensure_ascii=False, indent=2)}
"""


def discover_available_flash_models(api_key: str) -> list[str]:
    """Query Gemini ListModels to dynamically discover active Flash models for this key."""
    url = "https://generativelanguage.googleapis.com/v1beta/models"
    try:
        resp = requests.get(url, headers={"x-goog-api-key": api_key}, timeout=20)
        if not resp.ok:
            print(
                f"[WARN] ListModels returned HTTP {resp.status_code}: {resp.text[:200]}",
                file=sys.stderr,
            )
            return []
        raw_models = resp.json().get("models", [])
    except Exception as exc:
        print(f"[WARN] ListModels failed: {exc}", file=sys.stderr)
        return []

    candidates: list[str] = []
    skip_tokens = ("image", "audio", "tts", "embedding", "aqa", "robotics", "computer-use", "live")
    for m in raw_models:
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = (m.get("name") or "").removeprefix("models/")
        lower = name.lower()
        if "flash" not in lower:
            continue
        if any(tok in lower for tok in skip_tokens):
            continue
        candidates.append(name)

    def rank_model(name: str) -> tuple[int, float, int, str]:
        lower = name.lower()
        # Prefer rolling alias gemini-flash-latest first
        if lower == "gemini-flash-latest":
            return (0, 999.0, 0, lower)
        if lower == "gemini-flash-lite-latest":
            return (2, 999.0, 1, lower)
        # Extract version number e.g. 3.8, 3.0, 2.5
        match = re.search(r"gemini-(\d+(?:\.\d+)?)", lower)
        ver = float(match.group(1)) if match else 0.0
        is_lite = 1 if "lite" in lower else 0
        is_preview = 1 if ("preview" in lower or "exp" in lower) else 0
        return (1, -ver, is_lite * 2 + is_preview, lower)

    ranked = sorted(set(candidates), key=rank_model)
    if ranked:
        print(f"[INFO] Discovered active Flash models: {ranked[:8]}")
    return ranked


def call_gemini(prompt: str, api_key: str, preferred_model: str | None = None) -> tuple[dict[str, Any], str]:
    discovered = discover_available_flash_models(api_key)
    models: list[str] = []
    for m in ([preferred_model] if preferred_model else []) + discovered + DEFAULT_MODELS:
        if m and m not in models:
            models.append(m)

    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.4,
            "responseMimeType": "application/json",
        },
    }

    endpoints_to_try = [
        ("Gemini API", "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"),
        ("Vertex AI Express", "https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent"),
    ]

    last_error = "No models attempted"
    for provider_name, template in endpoints_to_try:
        # Only try Vertex AI Express fallback if Gemini API discovered 0 models (e.g. Vertex-only AQ key)
        if provider_name == "Vertex AI Express" and discovered:
            break
        for model in models[:8]:
            endpoint = template.format(model=model)
            try:
                print(f"[INFO] Calling {provider_name} model: {model}")
                resp = requests.post(endpoint, headers=headers, json=payload, timeout=90)
                if not resp.ok:
                    snippet = resp.text[:240].replace("\n", " ")
                    last_error = f"{provider_name} {model} HTTP {resp.status_code}: {snippet}"
                    print(f"[WARN] {last_error}", file=sys.stderr)
                    continue
                data = resp.json()
                parts = data["candidates"][0]["content"]["parts"]
                # Skip thought parts if thinking model includes them
                text_chunks = [p.get("text", "") for p in parts if not p.get("thought") and p.get("text")]
                text = ("".join(text_chunks) or parts[-1].get("text", "")).strip()
                text = re.sub(r"^```(?:json)?\s*", "", text)
                text = re.sub(r"\s*```$", "", text)
                return json.loads(text), endpoint
            except Exception as exc:
                last_error = f"{provider_name} {model} error: {exc}"
                print(f"[WARN] {last_error}", file=sys.stderr)

    raise RuntimeError(f"All Gemini models failed. Last error: {last_error}")


def build_offline_sample(
    today_kst: datetime,
    candidates: list[dict[str, Any]],
) -> dict[str, Any]:
    """Fallback sample builder when running with --sample-without-llm for UI preview."""
    micros = [c for c in candidates if c["tier"] == "microbrand"]
    majors = [c for c in candidates if c["tier"] != "microbrand"]
    pick_src = micros[0] if micros else candidates[0]
    rest = [c for c in (micros[1:4] + majors[:4]) if c["url"] != pick_src["url"]][:6]

    return {
        "headline": "실제 RSS 수집 테스트 — 마이크로브랜드와 데일리 툴워치 프리뷰",
        "editorial_note": (
            "이 화면은 Gemini API 키 등록 전, 실제 시계 매체 RSS에서 방금 수집한 기사로 만든 "
            "레이아웃 미리보기입니다. GitHub Secrets에 GEMINI_API_KEY를 등록하면 "
            "매일 아침 취향에 맞춘 한국어 큐레이션과 추천 사유로 자동 작성됩니다."
        ),
        "pick_of_the_day": {
            "brand": pick_src["source_name"],
            "model": pick_src["title"],
            "is_microbrand": pick_src["tier"] == "microbrand",
            "genre": "툴/필드",
            "price_original": "원문 확인",
            "price_krw_est": "API 연동 후 자동 환산",
            "case_size": "API 연동 후 추출",
            "movement": "API 연동 후 추출",
            "water_resistance": "확인 필요",
            "why_picked": (
                "실제 RSS 피드에서 수집된 최신 마이크로브랜드 기사입니다. "
                "Gemini API가 연동되면 1,000만 원 이하 · 41mm 이하 · 정통 파일럿 제외 · "
                "익스플로러 감성 기준으로 매칭 포인트를 구체적으로 작성해 드립니다."
            ),
            "pros": [
                "실제 시계 매체 RSS에서 실시간 수집 성공",
                "중복 방지 히스토리 자동 관리 지원",
            ],
            "cons": [
                "현재는 API 키 미연동 상태의 프리뷰 데이터입니다",
            ],
            "image_url": pick_src["image_url"],
            "source_name": pick_src["source_name"],
            "source_url": pick_src["url"],
        },
        "releases": [
            {
                "brand": item["source_name"],
                "model": item["title"],
                "is_microbrand": item["tier"] == "microbrand",
                "genre": "마이크로브랜드" if item["tier"] == "microbrand" else "신제품",
                "price_original": "원문 확인",
                "price_krw_est": "확인 필요",
                "case_size": "확인 필요",
                "movement": "확인 필요",
                "summary_ko": item["summary"] or "원문 링크에서 자세한 신제품 정보를 확인하세요.",
                "highlight": f"{item['source_name']} 최신 기사 ({item['published_kst']})",
                "image_url": item["image_url"],
                "source_name": item["source_name"],
                "source_url": item["url"],
            }
            for item in rest
        ],
    }


def update_index_and_history(
    issue: dict[str, Any],
    is_sample: bool = False,
) -> None:
    # 1. Update index.json
    index_data = load_json(INDEX_FILE, {"issues": [], "picks": []})
    date_str = issue["date"]

    # Remove existing entry for the same date (idempotent re-runs on the same day)
    # Also remove any old offline preview sample issues once a real Gemini issue is published
    if not is_sample:
        for old_issue in index_data.get("issues", []):
            if old_issue.get("is_sample") and old_issue["date"] != date_str:
                sample_file = ISSUES_DIR / f"{old_issue['date']}.json"
                if sample_file.exists():
                    sample_file.unlink()
        index_data["issues"] = [
            i for i in index_data.get("issues", [])
            if i["date"] != date_str and not i.get("is_sample")
        ]
        index_data["picks"] = [
            p for p in index_data.get("picks", [])
            if p["date"] != date_str and not p.get("is_sample")
        ]
    else:
        index_data["issues"] = [i for i in index_data.get("issues", []) if i["date"] != date_str]
        index_data["picks"] = [p for p in index_data.get("picks", []) if p["date"] != date_str]

    pick = issue["pick_of_the_day"]
    releases = issue.get("releases", [])
    micro_count = sum(1 for r in releases if r.get("is_microbrand")) + (
        1 if pick.get("is_microbrand") else 0
    )

    index_data["issues"].append(
        {
            "date": date_str,
            "day_of_week_ko": issue["day_of_week_ko"],
            "edition_number": issue["edition_number"],
            "headline": issue["headline"],
            "pick_title": f"{pick['brand']} {pick['model']}",
            "pick_genre": pick.get("genre", ""),
            "pick_price_krw": pick.get("price_krw_est", ""),
            "pick_image_url": pick.get("image_url", ""),
            "release_count": len(releases),
            "microbrand_count": micro_count,
            "is_sample": is_sample,
        }
    )
    index_data["issues"].sort(key=lambda x: x["date"], reverse=True)

    index_data["picks"].append(
        {
            "date": date_str,
            "day_of_week_ko": issue["day_of_week_ko"],
            "brand": pick["brand"],
            "model": pick["model"],
            "is_microbrand": bool(pick.get("is_microbrand", False)),
            "genre": pick.get("genre", ""),
            "price_original": pick.get("price_original", ""),
            "price_krw_est": pick.get("price_krw_est", ""),
            "case_size": pick.get("case_size", ""),
            "movement": pick.get("movement", ""),
            "why_picked": pick.get("why_picked", ""),
            "image_url": pick.get("image_url", ""),
            "source_name": pick.get("source_name", ""),
            "source_url": pick.get("source_url", ""),
            "is_sample": is_sample,
        }
    )
    index_data["picks"].sort(key=lambda x: x["date"], reverse=True)
    index_data["updated_at_kst"] = issue["generated_at_kst"]
    save_json(INDEX_FILE, index_data)

    # 2. Update history.json (skip polluting dedup history for offline sample preview)
    if is_sample:
        return

    history = load_json(HISTORY_FILE, {"seen_urls": [], "picked_models": []})
    seen_urls: list[str] = history.get("seen_urls", [])
    picked_models: list[dict[str, str]] = history.get("picked_models", [])

    new_urls = [normalize_url(pick.get("source_url", ""))] + [
        normalize_url(r.get("source_url", "")) for r in releases
    ]
    for u in new_urls:
        if u and u not in seen_urls:
            seen_urls.append(u)
    # Keep last 600 URLs
    history["seen_urls"] = seen_urls[-600:]

    pick_key = normalize_model_key(pick["brand"], pick["model"])
    picked_models = [p for p in picked_models if p.get("key") != pick_key]
    picked_models.append(
        {
            "date": date_str,
            "key": pick_key,
            "label": f"{pick['brand']} {pick['model']}",
        }
    )
    history["picked_models"] = picked_models[-180:]
    save_json(HISTORY_FILE, history)


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate daily Korean watch newsletter issue.")
    parser.add_argument(
        "--hours",
        type=int,
        default=None,
        help="Lookback window in hours (default: 84h on Mondays, 36h on Tue-Sun).",
    )
    parser.add_argument(
        "--date",
        type=str,
        default=None,
        help="Override issue date in YYYY-MM-DD (KST).",
    )
    parser.add_argument(
        "--sample-without-llm",
        action="store_true",
        help="Fetch live RSS and generate an offline layout preview without calling Gemini API.",
    )
    args = parser.parse_args()

    now_kst = datetime.now(KST)
    if args.date:
        today_kst = datetime.strptime(args.date, "%Y-%m-%d").replace(tzinfo=KST)
    else:
        today_kst = now_kst

    # On Mondays, look back over the whole weekend (84h); otherwise 36h
    lookback_hours = args.hours if args.hours is not None else (84 if today_kst.weekday() == 0 else 36)

    sources = load_json(SOURCES_FILE, [])
    preferences_text = PREFERENCES_FILE.read_text(encoding="utf-8")
    history = load_json(HISTORY_FILE, {"seen_urls": [], "picked_models": []})
    index_data = load_json(INDEX_FILE, {"issues": [], "picks": []})

    seen_url_set = set(history.get("seen_urls", []))
    recent_picks = [p["label"] for p in history.get("picked_models", [])]

    print(f"[INFO] Starting Daily Watch Brief for {today_kst.strftime('%Y-%m-%d')} (lookback={lookback_hours}h)")
    candidates, ok_sources = fetch_feed_articles(sources, lookback_hours, seen_url_set)
    print(f"[INFO] Collected {len(candidates)} unique candidate articles from {ok_sources}/{len(sources)} feeds")

    if not candidates:
        print("[ERROR] No candidate articles fetched from RSS feeds.", file=sys.stderr)
        return 1

    if not args.sample_without_llm:
        enrich_candidates_with_article_specs(candidates, max_fetch=24)

    api_key = ""
    gemini_endpoint = ""
    if args.sample_without_llm:
        curated = build_offline_sample(today_kst, candidates)
    else:
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            print(
                "[ERROR] GEMINI_API_KEY environment variable is not set. "
                "Set it in GitHub Secrets or run with --sample-without-llm for a preview.",
                file=sys.stderr,
            )
            return 1
        preferred_model = os.environ.get("GEMINI_MODEL", "").strip() or None
        prompt = build_gemini_prompt(today_kst, preferences_text, recent_picks, candidates)
        curated, gemini_endpoint = call_gemini(prompt, api_key, preferred_model=preferred_model)

    verify_and_match_images(curated, candidates, api_key=api_key, gemini_endpoint=gemini_endpoint)

    date_str = today_kst.strftime("%Y-%m-%d")
    real_issues = [i for i in index_data.get("issues", []) if not i.get("is_sample")]
    existing_dates = {i["date"]: i.get("edition_number", 1) for i in real_issues}
    if date_str in existing_dates:
        edition_num = existing_dates[date_str]
    else:
        max_ed = max((i.get("edition_number", 0) for i in real_issues), default=0)
        edition_num = max_ed + 1

    issue_payload = {
        "date": date_str,
        "day_of_week_ko": DAY_NAMES_KO[today_kst.weekday()],
        "edition_number": edition_num,
        "generated_at_kst": now_kst.strftime("%Y-%m-%d %H:%M KST"),
        "fetched_sources_count": ok_sources,
        "candidate_articles_count": len(candidates),
        "is_sample": bool(args.sample_without_llm),
        "headline": curated["headline"],
        "editorial_note": curated["editorial_note"],
        "pick_of_the_day": curated["pick_of_the_day"],
        "releases": curated.get("releases", []),
    }

    issue_path = ISSUES_DIR / f"{date_str}.json"
    save_json(issue_path, issue_payload)
    update_index_and_history(issue_payload, is_sample=bool(args.sample_without_llm))

    print(f"[SUCCESS] Saved issue #{edition_num} -> {issue_path}")
    print(f"[PICK] {issue_payload['pick_of_the_day']['brand']} {issue_payload['pick_of_the_day']['model']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
