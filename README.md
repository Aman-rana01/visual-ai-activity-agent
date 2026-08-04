# Visual AI Activity Agent

A Chrome extension that watches your browser screen, has Claude describe what
you are doing, and records it in a local SQLite database you own.

It is a self-monitoring tool: you install it on your own machine to see where
your time goes. Monitoring is off until you turn it on, visibly marked while it
runs, and every stored row is yours to export or delete.

## How it works

```
┌─ Chrome Extension (MV3) ───────────────┐     ┌─ Local API (Fastify) ──────────┐
│  content/observer.js                   │     │  POST /api/ingest              │
│   • metadata, DOM-mutation score       │     │   ├─ redacted JPEG + context   │
│   • rects of sensitive nodes           │     │   ├─ Claude Opus 5 vision      │
│              │                         │     │   │   → forced JSON schema     │
│  background/significance.js  ◄─────────┤     │   └─ write rows (idempotent)   │
│   • pure shouldCapture() decision      │     │                                │
│              │                         │     │  GET  /api/activities          │
│  offscreen/redact.js                   │     │  GET  /api/stats/summary       │
│   • mask rects, downscale, encode      │     │  GET  /api/export.{json,csv}   │
│              │                         │     │  DELETE /api/activities        │
│  background/queue.js                   │────►│  GET  /healthz                 │
│   • durable queue, retry w/ backoff    │ HTTP│                                │
│                                        │  +  │  SQLite + SQL migrations       │
│  popup/ · options/                     │Bear-│  /dashboard (static)           │
│   • consent, live status, settings     │ er  │                                │
└────────────────────────────────────────┘     └────────────────────────────────┘
```

The extension keeps a cheap always-on log of URLs, titles, tab switches, and
idle transitions. A pure `shouldCapture` function decides when the page has
changed enough to be worth a screenshot — new page, new title, significant DOM
change, or a long dwell — subject to a minimum interval and an hourly budget.

When it fires, the extension screenshots the tab, masks password and sensitive
fields **on an offscreen canvas before the image leaves the browser**, downscales
it, and POSTs it to a local API. The API calls Claude Opus 5 vision with a forced
JSON schema and writes the classification to SQLite.

The API key lives in the server's `.env`, never in the browser.

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:

| Variable | Meaning |
| --- | --- |
| `INGEST_TOKEN` | Any string. The extension must send the same one. Required. |
| `ANTHROPIC_API_KEY` | Optional. Leave empty to run with the offline heuristic analyzer. |
| `MODEL` | Defaults to `claude-opus-5`. Set `claude-haiku-4-5` for roughly 5x lower cost with weaker descriptions. |
| `RETAIN_SCREENSHOTS` | `false` by default, so only analysis text is stored. |
| `PORT` / `DB_PATH` | Defaults `8787` and `./data/activity.db`. |

Start the server:

```bash
npm start
```

It binds to `127.0.0.1:8787` and serves the dashboard at
<http://127.0.0.1:8787/dashboard/>.

## Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` directory.
3. Open the extension's **Settings** and paste the same `INGEST_TOKEN`.
4. Open the popup and click **Turn on**. Accept the consent dialog.

The badge reads `REC` whenever capture is live.

## Cost

A 1024px screenshot is roughly 1.2k image tokens. At Opus 5 rates ($5/$25 per
MTok) each capture costs around a cent, so a heavy hour of browsing at the
default 30-capture budget lands in the $0.30–0.40 range. The taxonomy system
prompt is marked cacheable, so repeat calls read it at a tenth of the price.

The levers are the hourly budget, the capture thresholds, and `MODEL`.

## Privacy

- **Off by default.** Nothing is captured until you enable it in the popup.
- **Visible when live.** The badge reads `REC`; the popup shows capture counts.
- **Never in incognito.** Hard no-op.
- **Blocklisted by default:** banking, login and signin pages, webmail, checkout
  paths, `chrome://`, `about:`, and extension pages. Editable in Settings. Any
  non-http(s) scheme and any unparseable URL is blocked — the check fails closed.
- **Masked before upload.** Password fields, `[data-sensitive]` elements,
  contenteditable regions, and card-number inputs are painted black at full
  resolution before the image is downscaled or encoded. If masking fails, the
  capture is dropped — there is no code path that uploads an unmasked image.
- **No keystroke logging, ever.** The content script never reads input values
  or listens for key events.
- **Your data.** The dashboard exports to JSON or CSV and deletes by range or
  entirely.

## Tests

```bash
npm test
```

138 tests. The suite runs with no network access and no API key: the analyzer is
injected, so tests use the deterministic heuristic or an explicit fake.

What is covered automatically:

- `shouldCapture` across every trigger and gate combination
- blocklist matching, including the substring and fail-closed cases
- redaction geometry: CSS-to-device-pixel conversion, outward rounding, clamping
- queue persistence, backoff, cap, and flush behavior
- the Claude request shape: image-block ordering, forced schema, cacheable
  system prompt, no prefill, no sampling params, refusal handling
- every API route against a real Fastify instance and a temp SQLite database

## Manual QA checklist

The Chrome runtime surface (`captureVisibleTab`, offscreen documents, incognito
behavior) is not covered by automated tests — faking it faithfully costs more
than it proves. Verify by hand after changes:

- [ ] With monitoring **off**, browse for a minute — `GET /api/activities`
      returns no new rows.
- [ ] Turn monitoring **on** — the badge reads `REC`.
- [ ] Visit three different sites — three activities appear in the dashboard
      with sensible AI summaries.
- [ ] Stay on one page past the dwell threshold — one further capture appears
      with `capture_reason` of `dwell-threshold`.
- [ ] Navigate rapidly through five pages inside the minimum interval — the
      extra navigations are suppressed, not captured.
- [ ] Open a page with a password field, set `RETAIN_SCREENSHOTS=true`, capture
      it, and confirm the stored image has the field blacked out.
- [ ] Open an incognito window and browse — no rows are recorded.
- [ ] Visit a blocklisted host — no rows are recorded.
- [ ] Stop the server, browse for a minute, restart it — the queued uploads
      arrive and nothing is lost.
- [ ] Unset `ANTHROPIC_API_KEY`, restart — `/healthz` reports the `heuristic`
      analyzer and captures still record.
- [ ] Click **Delete everything** on the dashboard — the timeline empties.

## Layout

```
extension/   MV3 extension: background, content, offscreen, popup, options
server/      Fastify API, SQLite schema, analyzers, dashboard
test/        vitest unit + integration suites
docs/        design spec and implementation plan
```

`docs/superpowers/specs/` holds the design and the reasoning behind it;
`docs/superpowers/plans/` holds the task-by-task implementation plan the code
was built from.

## Development history

Built as one feature branch per subsystem, each merged to `main` with
`--no-ff` so the branch topology and every merge commit survive:

```bash
git log --graph --oneline
```
