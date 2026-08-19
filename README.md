# CyberPins 🌍

[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?logo=javascript&logoColor=111)](https://developer.mozilla.org/docs/Web/JavaScript)
[![GitHub Pages](https://img.shields.io/badge/Hosted_on-GitHub_Pages-222?logo=github)](https://pages.github.com/)
[![GDELT](https://img.shields.io/badge/Data-GDELT-1769AA)](https://www.gdeltproject.org/)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/License-PolyForm_Noncommercial-6B7280)](LICENSE)

A global map of source-linked cybersecurity news, with 7-day, 30-day, and 3-month country coverage. Reports are public-news signals, not independently verified incidents.

## Explore the website

- Use the global or continent maps to inspect the last seven days and open direct publisher links. The displayed headlines are supplied by GDELT; classifications and fallback labels are written by CyberPins.
- **Unique reports this week** deduplicates by publisher URL and normalized headline in the selected map scope. **Mentioned Countries** counts the distinct associated countries remaining after the same URL/headline checks are applied within each country. One report can be associated with any country it mentions.
- The **News Archive** provides 7-day, 30-day, and 3-month country views from link metadata.
- Search using a country name, ISO code, or ccTLD such as `Denmark`, `DK`, or `.dk`.

> **Country-association note:** Associations come from GDELT searches and headline matching during collection. They may identify countries referenced in coverage rather than the location of an affected organization.

## Run locally

The site is static HTML, CSS, and JavaScript with no build step. Serve it over HTTP so the browser can load its JSON files.

```bash
python3 -m http.server 8080
```

Open [http://localhost:8080](http://localhost:8080); stop with `Ctrl+C`.

## Fetch data

The collector uses only the Python standard library, requires no API key, and prints progress as each country completes.

```bash
# Refresh the 7-day source dataset
python3 scripts/fetch_incidents.py --week

# Refresh the 30-day dataset
python3 scripts/fetch_incidents.py --month

# Refresh the 3-month dataset
python3 scripts/fetch_incidents.py --three-month
```

Exactly one mode flag is required: `--week`, `--month`, `--three-month`, or `--countries-only`. There is no default fetch. Use `--output` and `--coverage-output` to rename fetch outputs, repeated `--country CODE` options for selected countries, `--limit N` for a smoke test, or `--no-country-refresh` to use cached country metadata.

To compile all three windows into one superset without changing the source files, run:

```bash
python3 scripts/compile_incidents.py
```

This writes `data/incidents-all.json`. Within each country, the compiler retains the first record encountered across week, month, then three-month data and skips a later record when either its canonical URL or normalized title already exists. It records the contributing windows in `discovered_windows`. The website loads this compiled file and filters its stored GDELT dates into 7-day, 30-day, and 3-month views.

| Command | Report output | Coverage output | Role |
| --- | --- | --- | --- |
| `--week` | `data/incidents-week.json` | `data/coverage-week.json` | 7-day compiler input |
| `--month` | `data/incidents-month.json` | `data/coverage-month.json` | 30-day compiler input |
| `--three-month` | `data/incidents-three-month.json` | `data/coverage-three-month.json` | 90-day compiler input |

The collector searches GDELT's open DOC 2.0 metadata across the 245 entries in `data/countries.json`, using one conventional cybersecurity query and one AI-incident query per country. Persisted records contain the headline supplied by GDELT, direct URLs, publisher domains, GDELT observation dates, provenance, country/category metadata, and CyberPins-authored classifications and fallback labels. They contain no article body text, publisher summaries, or images. The stored `date` comes from GDELT's `seendate`—when GDELT observed the article—not necessarily the publisher's original publication time.

The collector starts at most one request per second and scans at most three countries concurrently. It honors `Retry-After`, with exponential backoff and jitter otherwise. Source approvals and review dates live in `data/sources.json`; collection stops if GDELT is not marked approved.

GitHub Actions refreshes the rolling 7-day data Monday–Saturday, the rolling 30-day data on Sunday, and the rolling 3-month data on day 1 (UTC). Day 1 takes precedence. Each successful fetch replaces its matching source dataset, rebuilds `incidents-all.json`, and commits both files. Coverage diagnostics are written beside each source incident file.

## Data files

- `data/countries.json` contains country names, ISO codes, continents, representative coordinates, ccTLDs, capitals, and aliases.
- `data/incidents-week.json`, `data/incidents-month.json`, and `data/incidents-three-month.json` contain the three source pulls used by the compiler.
- `data/incidents-all.json` is the compiled superset loaded by the map, weekly metrics, popups, and every News Archive view. The browser derives the 7-, 30-, and 90-day views from its stored dates.
- `data/coverage-week.json`, `data/coverage-month.json`, and `data/coverage-three-month.json` record scan and provider status for their matching runs.
- `data/world.geojson` supplies the map geometry.
- `data/sources.json` records approved sources, permitted fields, excluded fields, terms links, and review dates.

## Deploy with GitHub Pages

1. Under **Settings → Pages**, select **GitHub Actions** as the source.
2. Push to `main`, or run **Deploy website** manually. Data workflow commits also trigger deployment.

The project uses relative paths, so it works at `https://USERNAME.github.io/cybertracker/`.

## A note on the data

Automated matching can be incomplete, duplicated, rate-limited, or geographically wrong. Counts represent publisher links or country associations—not verified incidents. Headlines are supplied by GDELT and remain attributable to their publishers; CyberPins does not independently verify them. Pins use representative country coordinates, not organization locations. A missing pin does not prove no incident occurred. Always inspect the linked publisher.

Before rendering, the browser removes repeated URLs and repeated normalized headlines. Headline comparison ignores capitalization and repeated whitespace. Distinct headlines about the same real-world event can still appear separately; this is link/headline deduplication, not event clustering.

CyberPins welcomes correction, temporary-suppression, and removal requests, including copyright, privacy, inaccurate-association, and unlawful-content concerns. See [TAKEDOWN.md](TAKEDOWN.md). Inclusion does not imply affiliation, endorsement, or a finding that an incident occurred. See [DISCLAIMER.md](DISCLAIMER.md) before relying on the data.

## Credits

- Link discovery metadata: [GDELT](https://www.gdeltproject.org/data.html).
- Country metadata: [mledoze/countries](https://github.com/mledoze/countries), licensed under ODbL 1.0.
- Map geometry: [Natural Earth](https://www.naturalearthdata.com/), public domain.

## License

Project code is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE); commercial use requires separate permission. Data and third-party rights are documented separately in [DATA_LICENSE.md](DATA_LICENSE.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [PRIVACY.md](PRIVACY.md), [TAKEDOWN.md](TAKEDOWN.md), and [DISCLAIMER.md](DISCLAIMER.md).
