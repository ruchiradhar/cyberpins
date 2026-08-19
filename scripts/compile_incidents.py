#!/usr/bin/env python3
"""Compile the three incident windows into one deduplicated dataset."""
from __future__ import annotations

import argparse
import json
import re
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
DEFAULT_INPUTS = (
    ("week", DATA / "incidents-week.json"),
    ("month", DATA / "incidents-month.json"),
    ("three-month", DATA / "incidents-three-month.json"),
)


def normalized_title(value):
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def canonical_url(value):
    raw = str(value or "").strip()
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        return ""
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port
    except ValueError:
        return ""
    if port and not ((parsed.scheme.lower() == "http" and port == 80) or (parsed.scheme.lower() == "https" and port == 443)):
        host = f"{host}:{port}"
    path = parsed.path.rstrip("/") or "/"
    return urllib.parse.urlunsplit((parsed.scheme.lower(), host, path, parsed.query, ""))


def load_records(label, path):
    try:
        payload = json.loads(path.read_text())
    except FileNotFoundError as exc:
        raise SystemExit(f"missing input: {path}") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"invalid JSON in {path}: {exc}") from exc
    incidents = payload.get("incidents")
    if not isinstance(incidents, list):
        raise SystemExit(f"invalid incident list in {path}")
    return ((label, record) for record in incidents if isinstance(record, dict))


def compile_records(inputs):
    compiled = []
    seen_urls = {}
    seen_titles = {}
    skipped = 0

    for label, path in inputs:
        for window, record in load_records(label, path):
            country = str(record.get("country_code") or "").upper()
            url = canonical_url(record.get("source_url"))
            title = normalized_title(record.get("title"))
            if not country or not url:
                skipped += 1
                continue

            url_key = (country, url)
            title_key = (country, title) if title else None
            existing_index = seen_urls.get(url_key)
            if existing_index is None and title_key:
                existing_index = seen_titles.get(title_key)

            if existing_index is not None:
                windows = compiled[existing_index].setdefault("discovered_windows", [])
                if window not in windows:
                    windows.append(window)
                seen_urls[url_key] = existing_index
                if title_key:
                    seen_titles[title_key] = existing_index
                skipped += 1
                continue

            item = dict(record)
            item["discovered_windows"] = [window]
            compiled.append(item)
            index = len(compiled) - 1
            seen_urls[url_key] = index
            if title_key:
                seen_titles[title_key] = index

    compiled.sort(key=lambda item: (item.get("date", ""), item.get("source_url", "")), reverse=True)
    return compiled, skipped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", default="incidents-all.json", help="output filename inside data/")
    args = parser.parse_args()

    incidents, skipped = compile_records(DEFAULT_INPUTS)
    output = DATA / args.output
    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "mode": "compiled-gdelt-metadata",
        "schema_version": 1,
        "source_files": [path.name for _, path in DEFAULT_INPUTS],
        "deduplication": "Within each country, retain the first record unless its canonical URL or normalized title already exists.",
        "incidents": incidents,
    }
    output.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    print(f"Wrote {len(incidents)} records to {output}; skipped {skipped} duplicate or invalid records.")


if __name__ == "__main__":
    main()
