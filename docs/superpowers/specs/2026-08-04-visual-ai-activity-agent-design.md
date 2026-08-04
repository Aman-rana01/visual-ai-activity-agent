# Visual AI Activity Agent — Design

**Date:** 2026-08-04
**Status:** Approved

## Purpose

A Chrome extension that watches the browser screen, understands what the user is
doing, and records that understanding in a database. The user installs it on
their own machine to monitor their own activity — a self-monitoring tool in the
tradition of RescueTime or ActivityWatch, not a covert surveillance tool.

That distinction drives real design constraints, not just intent:

- Monitoring is **off** until the user explicitly enables it.
- When capture is live, it is **visibly** live.
- Sensitive regions are masked **before** any image leaves the browser.
- The user can see, export, and delete every stored record.

An agent that tracks everything a person sees is only legitimate when the person
being tracked is the one who turned it on and can turn it off. Every privacy
control below exists to keep that true.

## Success criteria

1. Install the unpacked extension, enable it, browse — activity rows appear in
   the database within seconds, each with an AI-written description of what the
   user was doing.
2. The dashboard shows a timeline, per-category and per-domain time totals, and
   working export and purge controls.
3. Password fields are masked in every stored or transmitted screenshot.
4. `npm test` passes with no network access and no API key configured.
5. `git log --graph` shows the full development history with merge commits
   intact.

## Architecture

Three units with narrow interfaces. Each can be understood, tested, and changed
without reading the others.

```
┌─ Chrome Extension (MV3) ───────────────┐     ┌─ Local API (Fastify) ──────────┐
│                                        │     │                                │
│  content/observer.js                   │     │  POST /api/ingest              │
│   • page metadata, DOM-mutation score  │     │   ├─ redacted JPEG + context   │
│   • rects of sensitive nodes           │     │   ├─ Claude Opus 5 vision      │
│              │                         │     │   │   → forced JSON schema     │
│  background/significance.js  ◄─────────┤     │   └─ write rows (idempotent)   │
│   • pure shouldCapture() decision      │     │                                │
│              │                         │     │  GET  /api/activities          │
│  offscreen/redact.js                   │     │  GET  /api/stats/summary       │
│   • mask rects, downscale, encode      │     │  GET  /api/export.{json,csv}   │
│              │                         │     │  DELETE /api/activities        │
│  background/uploader.js                │────►│  GET  /healthz                 │
│   • durable queue, retry w/ backoff    │ HTTP│                                │
│                                        │  +  │  SQLite (better-sqlite3)       │
│  popup/ · options/                     │Bear-│  + numbered SQL migrations     │
│   • consent, live status, settings     │ er  │  /dashboard (static)           │
└────────────────────────────────────────┘     └────────────────────────────────┘
```

### Why the backend proxies the AI call

The extension never holds the Anthropic API key. It POSTs a redacted image plus
context to the local API, which calls Claude and stores the result. This puts the
key in server `.env` instead of `chrome.storage` (readable by anyone with the
browser profile), and puts retries, rate limiting, and cost control in one
testable place. The extension stays deliberately dumb.

## Unit 1 — Chrome Extension (MV3)

### Manifest and permissions

Each permission is present for one reason and no more:

| Permission | Why |
| --- | --- |
| `tabs` | URL/title of the active tab; detect tab switches |
| `activeTab`, `scripting` | inject the observer content script |
| `storage` | consent flag, settings, durable upload queue |
| `alarms` | dwell-threshold timers that survive worker suspension |
| `idle` | stop attributing time when the user walks away |
| `offscreen` | canvas redaction (service workers have no DOM) |
| `<all_urls>` host | required by `chrome.tabs.captureVisibleTab` |

### `content/observer.js`

Runs in the page. Reports to the service worker:

- Page metadata: title, heading text, canonical URL.
- A **DOM-mutation score** — a decaying counter fed by `MutationObserver`, used
  as a "the page changed meaningfully" signal for SPAs that never navigate.
- An activity heartbeat from scroll and click events (presence, not content).
- **Bounding rects of sensitive elements**: `input[type=password]`,
  `[data-sensitive]`, and `contenteditable` regions.

It does **not** listen for `keydown`, read input values, or capture form
contents. Keystroke logging is out of scope permanently, not just for v1.

### `background/significance.js`

The interesting logic, and a pure function so it can be tested exhaustively:

```js
shouldCapture(prevState, nextState, config, now) -> { capture: bool, reason: string }
```

Capture triggers:

- origin or pathname changed
- document title changed
- dwell on the current page exceeded `dwellThresholdMs` since the last capture
- DOM-mutation score exceeded `mutationThreshold`

All triggers are gated by:

- `minIntervalMs` — a hard floor between captures
- `maxCapturesPerHour` — a rolling budget (default 30)

Returning a `reason` keeps the decision auditable: every stored activity records
why it was captured.

### `offscreen/redact.js`

An offscreen document (service workers have no `canvas`). Given the captured
image and the sensitive rects:

1. Draw the image to a canvas.
2. Fill every sensitive rect with opaque black.
3. Downscale so the long edge is at most 1024px.
4. Encode JPEG at quality 0.7 and return base64.

Order matters: masking happens before downscaling and before encoding, so no
code path can transmit an unmasked buffer. Rect coordinates are scaled by the
device pixel ratio, since `captureVisibleTab` returns physical pixels while
`getBoundingClientRect` returns CSS pixels — this is the one piece of arithmetic
here worth unit-testing carefully.

### `background/uploader.js`

A durable queue. Each item gets a client-generated ULID as its idempotency key
and is persisted to `chrome.storage.local` before the first send attempt, so a
suspended service worker or an offline backend loses nothing. Failures retry with
exponential backoff and jitter; the queue is capped and drops oldest-first with a
logged count, so a long outage cannot grow storage without bound.

### Popup and options

The popup is the consent and control surface: a master toggle (off on first run),
live status, today's summary, and a link to the dashboard. When capture is
enabled the extension badge reads `REC` — the state is never ambiguous.

The options page holds: backend URL, shared token, capture interval and
thresholds, hourly budget, screenshot-retention opt-in, and the domain blocklist.

### Privacy controls (all four in scope)

1. **Consent gate + visible indicator.** Off on first run; nothing is captured
   until the user enables it. `REC` badge plus popup status whenever live.
2. **Domain blocklist + incognito exclusion.** Ships with sensible defaults
   (banking, login, webmail, `chrome://`, `about:`, extension pages), editable by
   the user. Hard no-op in incognito windows.
3. **Data control.** The dashboard lists every stored record, exports to
   JSON/CSV, and deletes by range or wipes everything.
4. **Screenshot redaction.** As described above — masked before upload.

## Unit 2 — Local API (Fastify + SQLite)

### Schema

Numbered SQL migration files, applied in order at boot.

- `sessions` — id, started_at, ended_at, user_agent, extension_version
- `events` — id, session_id, ts, type, url, meta (JSON). The cheap always-on
  backbone: tab switches, idle transitions, navigations.
- `activities` — id (client ULID, unique), session_id, ts, url, origin, path,
  title, dwell_ms, capture_reason, category, summary, app, confidence, analyzer
- `screenshots` — id, activity_id, sha256, width, height, bytes, image blob.
  Written **only** when retention is opted in; otherwise just the analysis text
  is kept.

`activities.id` carries a UNIQUE constraint, so a retried upload is a no-op
rather than a duplicate row.

### Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /api/ingest` | batch of events + optional image; idempotent by ULID |
| `GET /api/activities` | paginated timeline, filterable by range and category |
| `GET /api/stats/summary` | per-category and per-domain totals |
| `GET /api/export.json` / `.csv` | full export |
| `DELETE /api/activities` | purge by `?before=` range, or all |
| `GET /healthz` | liveness, migration state, analyzer mode |

Auth is a shared bearer token from `.env`, checked on every route except
`/healthz`. Without it, any web page could POST to `localhost` and write to the
user's database.

### The AI call

Per the current Anthropic API contract:

- Model `claude-opus-5`, configurable via `MODEL` env var.
- The image content block comes **before** the text block.
- `source: { type: "base64", media_type: "image/jpeg", data }`.
- System prompt carries the category taxonomy and is marked
  `cache_control: { type: "ephemeral" }`. Opus 5 caches from 512 tokens, so the
  taxonomy qualifies and repeat calls read it at ~0.1x.
- `output_config.format` with a JSON schema forces the response shape:
  `{ summary, category, app, confidence }`. Validation happens at the API layer,
  so a malformed response is retried by the model rather than parsed by us. No
  assistant prefill — it returns 400 on Opus 5.
- `output_config.effort: "low"` with adaptive thinking left on. Classification
  does not need deep reasoning, and explicitly disabling thinking on Opus 5 risks
  `<thinking>` tags leaking into the response.

**Cost.** A 1024px JPEG is roughly 1.2k image tokens. At Opus 5 rates
($5/$25 per MTok) a capture lands near $0.01, so a heavy hour of browsing at the
default 30-capture budget is in the $0.30–0.40 range. The hourly budget,
significance gating, and prompt caching are the levers; `MODEL=claude-haiku-4-5`
is available for roughly a 5x reduction with somewhat weaker descriptions.

**Fallback analyzer.** With no API key set, the server uses a deterministic
heuristic analyzer that categorizes from URL and title alone. The extension,
dashboard, and full test suite therefore work with zero credentials — which is
also what keeps the tests offline.

### Dashboard

Static HTML/CSS/JS served by Fastify at `/dashboard`: activity timeline, category
breakdown, per-domain time, and the export and purge controls. No build step and
no CDN dependencies, so it works offline.

## Error handling

| Failure | Behavior |
| --- | --- |
| Backend unreachable | queue persists, retries with backoff; nothing lost |
| `captureVisibleTab` fails (protected page) | log event, skip screenshot, keep metadata |
| Anthropic rate limit / 5xx | retry with backoff, then fall back to heuristic analyzer and record `analyzer` accordingly |
| Anthropic `stop_reason: "refusal"` | store the activity with a null summary rather than crashing; `stop_reason` is checked before reading content |
| Malformed model output | schema validation makes the model retry; on repeat failure, heuristic fallback |
| Offscreen document unavailable | skip the capture rather than send an unredacted image |
| Migration failure at boot | refuse to start; surface the error on `/healthz` |

The last two are the load-bearing ones: both fail *closed*. There is no path
where a redaction failure results in an unredacted upload.

## Testing

- **vitest unit tests** for the pure logic: `shouldCapture` across all trigger
  and gate combinations, redaction rect scaling, queue retry and cap behavior,
  and the heuristic categorizer.
- **Integration tests** against the real Fastify app via `inject()` and a
  temporary SQLite file: ingest idempotency, auth rejection, pagination, export
  shape, purge semantics, migration application.
- **A fake analyzer** injected by dependency, so the suite runs deterministically
  with no network and no API key.

Not covered by automated tests: the Chrome runtime surface itself
(`captureVisibleTab`, offscreen documents, incognito behavior). Those are
verified by a documented manual checklist in the README, because faithfully
faking them costs more than it proves.

## Repository layout

```
extension/          manifest.json, background/, content/, offscreen/, popup/, options/
server/             app.js, routes/, db/migrations/, analyzer/ (claude.js, heuristic.js)
server/public/      dashboard
test/               unit/, integration/
docs/superpowers/   specs/, plans/
```

## Git history

One feature branch per subsystem, merged to `main` with `--no-ff` so every merge
commit survives. No squashing, no rebasing away history — the branch topology is
part of the deliverable.

## Out of scope

Keystroke logging. Cross-device sync. Multi-user accounts. Remote or hosted
deployment. Capturing browser chrome or other applications. Any covert or
indicator-free operating mode.
