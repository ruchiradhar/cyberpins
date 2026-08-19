#!/usr/bin/env python3
"""Build link-only cyber-report metadata from GDELT's open dataset."""
from __future__ import annotations

import argparse, hashlib, html, json, random, re, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
COUNTRIES_URL = "https://cdn.jsdelivr.net/gh/mledoze/countries@master/countries.json"
GDELT_DOC_URL = "https://api.gdeltproject.org/api/v2/doc/doc"
GDELT_DATA_URL = "https://www.gdeltproject.org/data.html"
HEADERS = {"User-Agent": "CyberPins/3.0 (public-interest link index; contact repository owner)"}
GDELT_MAX_WINDOW, GDELT_MAX_RECORDS = 90, 250
CONVENTIONAL_QUERY = '(cyberattack OR ransomware OR "data breach" OR malware OR hacked OR "cyber attack")'
AI_QUERY = '(AI OR LLM OR OpenAI) (breach OR hack OR intrusion OR incident OR compromised OR exploit)'
CATEGORY_TERMS = (
    ("Ransomware", ("ransomware", "ransom attack")),
    ("Data breach", ("data breach", "data leak", "records exposed", "information exposed")),
    ("Malware", ("malware", "spyware", "infostealer", "trojan")),
    ("AI-agent incident", ("ai agent", "autonomous agent", "agentic ai", "ai model", "llm", "openai")),
    ("Cyberattack", ("cyberattack", "cyber attack", "hacked", "hack", "intrusion", "compromised")),
)


class RateLimiter:
    def __init__(self, requests_per_second):
        self.interval, self.lock, self.next_request = 1 / requests_per_second, threading.Lock(), 0.0

    def wait(self):
        with self.lock:
            now = time.monotonic()
            delay = max(0.0, self.next_request - now)
            self.next_request = max(now, self.next_request) + self.interval
        if delay: time.sleep(delay)


GDELT_LIMITER = RateLimiter(1)


def ensure_source_approved():
    registry = json.loads((DATA / "sources.json").read_text())
    gdelt_source = registry.get("sources", {}).get("gdelt")
    if not gdelt_source or gdelt_source.get("status") != "approved":
        raise RuntimeError("GDELT is not approved in data/sources.json")


def request(url, attempts=4, headers=None, limiter=None):
    for attempt in range(attempts):
        if limiter: limiter.wait()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers or HEADERS), timeout=45) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt == attempts - 1: raise
            retry_after = 0
            if isinstance(exc, urllib.error.HTTPError):
                try: retry_after = float(exc.headers.get("Retry-After", 0))
                except (TypeError, ValueError): pass
            time.sleep(max(retry_after, 2 ** attempt + random.random()))


def load_countries(refresh=True):
    cached = json.loads((DATA / "countries.json").read_text())
    if not refresh: return cached
    try: raw = json.loads(request(COUNTRIES_URL))
    except Exception as exc:
        print(f"warning: country refresh failed; using cache: {exc}", flush=True)
        return cached
    countries = []
    for item in raw:
        code, coords, continent = item.get("cca2", "").upper(), item.get("latlng") or [], item.get("region", "")
        if not code or len(coords) != 2 or continent in {"Antarctica", "Antarctic"}: continue
        if continent == "Americas": continent = "South America" if "South America" in item.get("subregion", "") else "North America"
        tlds = [value.lower() for value in item.get("tld", []) if re.fullmatch(r"\.[a-z]{2}", value.lower())]
        aliases = [value for value in item.get("altSpellings", []) if len(value) >= 5]
        countries.append({"code": code, "name": item["name"]["common"], "official_name": item["name"].get("official", item["name"]["common"]), "continent": continent, "lat": coords[0], "lon": coords[1], "tlds": tlds, "capitals": item.get("capital", []), "aliases": aliases})
    countries.sort(key=lambda country: (country["continent"], country["name"]))
    (DATA / "countries.json").write_text(json.dumps(countries, indent=2, ensure_ascii=False) + "\n")
    return countries


def strip_markup(value): return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(value or ""))).strip()


def parse_gdelt_date(value):
    cleaned = str(value or "").strip()
    for pattern in ("%Y%m%dT%H%M%SZ", "%Y%m%d%H%M%S", "%Y-%m-%dT%H:%M:%SZ"):
        try: return datetime.strptime(cleaned, pattern).replace(tzinfo=timezone.utc)
        except ValueError: pass
    raise ValueError(f"unsupported GDELT date: {cleaned}")


def category_for(headline, fallback):
    normalized = headline.lower()
    return next((category for category, terms in CATEGORY_TERMS if any(term in normalized for term in terms)), fallback)


def gdelt_queries(country):
    location = json.dumps(country["name"], ensure_ascii=False)
    return ((f"{CONVENTIONAL_QUERY} {location}", "Cybersecurity"), (f"{AI_QUERY} {location}", "AI security incident"))


def make_report(country, article, fallback_category):
    url = str(article.get("url") or "").strip()
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc: return None
    headline = strip_markup(article.get("title"))
    if not headline: return None
    try: published = parse_gdelt_date(article.get("seendate"))
    except ValueError: return None
    category = category_for(headline, fallback_category)
    return {"id": hashlib.sha256((url + country["code"]).encode()).hexdigest()[:16], "date": published.date().isoformat(), "country_code": country["code"], "title": headline, "display_label": f"{category} report associated with {country['name']}", "category": category, "status": "reported", "source_name": parsed.netloc.removeprefix("www.")[:100], "source_url": url, "discovered_via": "GDELT DOC 2.0", "metadata_source_url": GDELT_DATA_URL}


def gdelt(country, window):
    articles = []
    for query, fallback_category in gdelt_queries(country):
        params = urllib.parse.urlencode({"query": query, "mode": "artlist", "format": "json", "maxrecords": GDELT_MAX_RECORDS, "timespan": f"{min(window, GDELT_MAX_WINDOW)}d", "sort": "datedesc"})
        payload = json.loads(request(f"{GDELT_DOC_URL}?{params}", limiter=GDELT_LIMITER))
        articles.extend((article, fallback_category) for article in payload.get("articles", []))
    reports = {}
    for article, fallback_category in articles:
        report = make_report(country, article, fallback_category)
        if report: reports.setdefault(report["source_url"], report)
    return list(reports.values())


def normalized(value): return re.sub(r"\s+", " ", str(value or "").casefold()).strip()


def headline_mentions(headline, term):
    term = normalized(term)
    return bool(term and re.search(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])", normalized(headline)))


def clean_associations(reports, countries):
    by_url = {}
    for report in reports: by_url.setdefault(report["source_url"], []).append(report)
    cleaned = []
    for candidates in by_url.values():
        headline, candidate_codes, explicit = candidates[0].get("title", ""), {item["country_code"] for item in candidates}, set()
        for country in countries:
            if country["code"] not in candidate_codes: continue
            terms = [country["name"], country.get("official_name"), *country.get("aliases", [])]
            if any(headline_mentions(headline, term) for term in terms): explicit.add(country["code"])
        for report in candidates:
            if not explicit or report["country_code"] in explicit:
                cleaned.append(report)
    return cleaned


def scan(country, window):
    try:
        found = gdelt(country, window)
        status = {"gdelt-doc": {"status": "ok", "results": len(found)}}
    except Exception as exc:
        found, status = [], {"gdelt-doc": {"status": "error", "error": str(exc)[:180], "results": 0}}
    return country, found, status


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-country-refresh", action="store_true")
    parser.add_argument("--limit", type=int, help="scan N countries for a smoke test")
    parser.add_argument("--country", action="append", metavar="CODE", help="scan one ISO code (repeatable)")
    period = parser.add_mutually_exclusive_group(required=True)
    period.add_argument("--week", action="store_true", help="fetch 7 days into incidents-week.json")
    period.add_argument("--month", action="store_true", help="fetch 30 days into incidents-month.json")
    period.add_argument("--three-month", action="store_true", help="fetch 90 days into incidents-three-month.json")
    period.add_argument("--countries-only", action="store_true", help="refresh only cached country metadata")
    parser.add_argument("--output", help="override the incident filename inside data/")
    parser.add_argument("--coverage-output", help="override the coverage filename inside data/")
    args = parser.parse_args()
    ensure_source_approved()
    countries = load_countries(not args.no_country_refresh)
    if args.countries_only:
        print(f"wrote {len(countries)} countries", flush=True)
        return
    if args.week: args.window, default_output, default_coverage = 7, "incidents-week.json", "coverage-week.json"
    elif args.month: args.window, default_output, default_coverage = 30, "incidents-month.json", "coverage-month.json"
    else: args.window, default_output, default_coverage = GDELT_MAX_WINDOW, "incidents-three-month.json", "coverage-three-month.json"
    args.output, args.coverage_output = args.output or default_output, args.coverage_output or default_coverage
    if args.country:
        requested = {code.upper() for code in args.country}
        targets = [country for country in countries if country["code"] in requested]
        missing = requested - {country["code"] for country in targets}
        if missing: parser.error(f"unknown country code(s): {', '.join(sorted(missing))}")
    else: targets = countries
    if args.limit: targets = targets[:args.limit]
    print(
        f"Starting {args.window}-day GDELT fetch for {len(targets)} countries "
        f"(up to 3 concurrently)...",
        flush=True,
    )
    reports, coverage = [], {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(scan, country, args.window): country for country in targets}
        for number, future in enumerate(as_completed(futures), 1):
            country, found, status = future.result()
            reports.extend(found)
            coverage[country["code"]] = {"country": country["name"], "continent": country["continent"], "providers": status, "results": len(found)}
            provider_status = status["gdelt-doc"]["status"]
            result_text = f"{len(found)} reports" if provider_status == "ok" else "ERROR"
            print(
                f"[{number}/{len(targets)}] {country['code']} {country['name']}: {result_text}",
                flush=True,
            )
    reports = clean_associations(reports, countries)
    output_path = DATA / args.output
    retention_days = args.window
    cutoff = (datetime.now(timezone.utc) - timedelta(days=retention_days)).date().isoformat()
    reports = [report for report in reports if report.get("date", "") >= cutoff]
    reports = list({report["id"]: report for report in reports}.values())
    reports.sort(key=lambda report: (report["date"], report["source_url"]), reverse=True)
    now = datetime.now(timezone.utc).isoformat()
    output_path.write_text(json.dumps({"updated_at": now, "mode": "gdelt-metadata", "schema_version": 3, "window_days": retention_days, "content_policy": "GDELT-supplied headlines, link metadata, and CyberPins-authored classifications; no article text, summaries, or images.", "incidents": reports}, indent=2, ensure_ascii=False) + "\n")
    failed = sum(1 for item in coverage.values() if item["providers"]["gdelt-doc"]["status"] == "error")
    (DATA / args.coverage_output).write_text(json.dumps({"updated_at": now, "query_window_days": args.window, "dataset_window_days": retention_days, "countries_expected": len(targets), "countries_scanned": len(coverage), "countries_failed": failed, "providers": ["gdelt-doc"], "coverage": coverage}, indent=2, ensure_ascii=False) + "\n")
    print(
        f"Finished: wrote {len(reports)} link records; "
        f"{len(coverage)}/{len(targets)} countries scanned; {failed} total failures",
        flush=True,
    )


if __name__ == "__main__": main()
