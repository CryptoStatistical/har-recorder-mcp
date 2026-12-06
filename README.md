# HAR Recorder MCP

MCP server that lets Codex, Claude, and other MCP clients **record real, user-driven browsing sessions**
(logins included) and produce **complete** HAR files — http-only cookies
included, request/response headers, post-data and response bodies,
**traffic from pages, iframes, workers, service workers and WebSocket frames**.

It fixes the usual gaps of existing HAR exporters: missing http-only cookies,
recordings that never start, absent service-worker fetches. Capture runs via
**browser-level CDP auto-attach** (not per-page), so it catches every target.
See [`BLUEPRINT.md`](./BLUEPRINT.md).

## Quickstart

```bash
git clone https://github.com/CryptoStatistical/har-recorder-mcp.git
cd har-recorder-mcp
npm install
npm run build
```

The server uses **Google Chrome** when available (best for real logins) and
falls back to Playwright's Chromium. To force/install the latter:

```bash
npm run install:browser   # playwright install chromium
```

Run the local dashboard without MCP:

```bash
npm run ui
# opens http://127.0.0.1:4477
```

## Install as an MCP server

Register the built server (`dist/index.js`) with your MCP client. Use an
**absolute path** for both `node` and the script — MCP clients often launch with a
minimal environment. Find your node path with `which node` (e.g. `/opt/homebrew/bin/node`).

### Codex CLI / IDE extension

Codex supports local stdio MCP servers. The CLI and IDE extension read MCP
configuration from `~/.codex/config.toml`; trusted projects can also use a
project-local `.codex/config.toml`.

Install from a fresh clone:

```bash
git clone https://github.com/CryptoStatistical/har-recorder-mcp.git
cd har-recorder-mcp
npm install
npm run build
NODE_BIN="$(which node)"
RECORDER_DIR="$(pwd)"
codex mcp add har-recorder --env HAR_RECORDER_ROOT="$RECORDER_DIR" -- "$NODE_BIN" "$RECORDER_DIR/dist/index.js"
```

Verify inside Codex:

```bash
codex mcp --help
# then, in the Codex TUI:
# /mcp
```

Manual `config.toml` alternative:

```toml
[mcp_servers.har-recorder]
command = "/opt/homebrew/bin/node"
args = ["/absolute/path/to/har-recorder-mcp/dist/index.js"]
startup_timeout_sec = 20
tool_timeout_sec = 300

[mcp_servers.har-recorder.env]
HAR_RECORDER_ROOT = "/absolute/path/to/har-recorder-mcp"
PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
```

Notes for Codex:

- Restart Codex or open a new session after adding the MCP server.
- Use `/mcp` in the Codex TUI to confirm `har-recorder` is connected.
- `HAR_RECORDER_ROOT` decides where `.recording/` is created. Pin it to the
  cloned repo or to another private recordings directory.
- The server advertises MCP `instructions`, so Codex knows the safe workflow:
  `start_recording` → browse/login → `stop_recording` before `close_browser`.

### Claude Code (CLI)

```bash
claude mcp add har-recorder -s user -- /opt/homebrew/bin/node /absolute/path/to/har-recorder-mcp/dist/index.js
```

- `-s user` → available in every project. Use `-s local` for the current project only,
  or `-s project` to share it via a committed `.mcp.json`.
- Verify with `claude mcp list` (should show `har-recorder … ✔ Connected`).
- A newly added server is loaded in the **next** Claude Code session (restart/reconnect).

### Claude Desktop (JSON)

Edit `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`,
Windows: `%APPDATA%\Claude\`) and add an entry under `mcpServers`:

```json
{
  "mcpServers": {
    "har-recorder": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/absolute/path/to/har-recorder-mcp/dist/index.js"],
      "env": {
        "HAR_RECORDER_ROOT": "/path/to/recordings",
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
      }
    }
  }
}
```

Then **restart Claude Desktop** to load it.

`HAR_RECORDER_ROOT` decides where `.recording/` is created (default: the client's
cwd — set it explicitly for Desktop, whose cwd is unpredictable).
`HAR_RECORDER_HEADLESS=1` forces headless mode (handy for CI/tests).

### Attach mode (record an already-open browser)

Besides launching Chrome, the server can **attach to a Chrome the user is already
using**, as long as it was started with remote debugging:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222
```

Then `start_recording({ attachToPort: 9222 })`: it records without launching
anything; `close_browser` only disconnects (it does not close the user's browser).

## Simple usage (natural language)

Tool descriptions are in English and tuned for triggering, so a plain
natural-language prompt — in any language — is enough to invoke them:

- _"record a session and capture the login traffic"_ → `start_recording`
- _"stop and save the HAR"_ → `stop_recording`
- _"show the POST requests to /api"_ → `list_requests`
- _"give me the http-only cookies"_ → `get_cookies`

## Prompt menu (guided steps)

Besides the tools, the server exposes **MCP prompts** for clients that render
them as a selectable menu (for example Claude Code / Desktop) — a guided
workflow you can click through instead of remembering the tool order. Codex also
reads the server-level MCP `instructions`, so the same workflow is available
through natural language.

| Prompt | What it does |
|--------|--------------|
| `guide` | Shows the recommended steps (start → navigate → checkpoint → stop/analyze → close). |
| `start-recording` | Starts a recording (optional `site`, `label`). |
| `mark-checkpoint` | Marks a checkpoint (`label`). |
| `stop-and-analyze` | Stops capture and reconstructs where you went. |
| `close-browser` | Closes Chrome — saves the HAR first if a recording is still active. |

> ⚠️ Closing the browser while a recording is still **active** discards the unsaved
> capture (the HAR is never assembled). The `close-browser` and `guide` prompts
> enforce `stop_recording` **before** `close_browser`, so nothing is lost.

## Workflow

1. Agent → `start_recording(url, label?)` → Chrome opens (headful), capture
   starts in the background, returns a `recordingId`.
2. **You** navigate and log in inside the browser. (The agent may ask whether a login
   is needed, persistent vs clean profile, whether to capture bodies.)
3. (optional) `mark_checkpoint("login done")` to segment and improve the name.
4. Agent → `stop_recording(recordingId)` → assembles the HAR, names it from
   titles/host/checkpoints, creates the `.zip` and the `summary.md`.
5. Codex and Claude can query the capture with `list_requests` / `get_request` /
   `get_cookies` without dumping the whole HAR into context.

## Output

```
.recording/
├── index.json
├── 2026-06-22_143052__example-com__login__dashboard/
│   ├── session.har          # complete HAR (http-only included)
│   ├── session.har.gz
│   ├── 2026-06-22_..._dashboard.zip   # deliverable package (split into .zip.001… if >20 MB)
│   ├── metadata.json
│   ├── summary.md           # reconstruction guide
│   └── cookies.json         # full cookie jar (incl. http-only)
└── .chrome-profile/         # persistent profile (logins kept)
```

### Large bundles (transfer split)

A full HAR can be large. If the `.zip` exceeds **20 MB** (a common upload cap),
`stop_recording` also writes it as numbered parts — `<name>.zip.001`,
`<name>.zip.002`, … each ≤ 20 MB — and returns a `transfer` block listing them
plus the rejoin command. Send **all** parts, then reconstruct **before** opening
the HAR:

```bash
cat <name>.zip.*  > <name>.zip      # rejoin in numeric order
unzip <name>.zip                    # extracts session.har and the rest
```

Windows (PowerShell): `cmd /c copy /b <name>.zip.001+<name>.zip.002 <name>.zip`.
`summary.md` carries the same steps; the single `.zip` is kept too for local use.

## ⚠️ Security

`.recording/` contains **live session tokens and cookies**. It is already in
`.gitignore`. Don't share the zips. Use `profile: "fresh"` for isolated captures.

## Available tools

| Tool | Description |
|------|-------------|
| `start_recording` | Opens Chrome headful (or attaches via `attachToPort`) and starts complete CDP capture of every target. `{ url?, label?, profile?, captureBodies?, channel?, attachToPort? }` |
| `get_session_status` | Live status (duration, request count, pages, checkpoints). `{ recordingId? }` |
| `mark_checkpoint` | Marks a step (e.g. "login done"). `{ label, recordingId? }` |
| `stop_recording` | Assembles HAR + zip + summary + cookie jar; splits the zip into ≤20 MB parts (`.zip.001…`) when it is large and returns a `transfer` block to rejoin them. `{ recordingId? }` |
| `list_recordings` | Lists known recordings. |
| `delete_recording` | Permanently deletes one saved recording; refuses the active one. `{ recordingId }` |
| `clear_recordings` | Permanently clears inactive recordings; optionally only old ones. `{ confirm: true, olderThanDays? }` |
| `list_requests` | Filterable summary list, without dumping the HAR. `{ recordingId, method?, status?, urlContains?, mimeType?, resourceType?, limit?, offset? }` |
| `get_request` | Full HAR entry for a request (WebSocket frames in `_webSocketMessages`). `{ recordingId, index? \| requestId? \| urlContains? }` |
| `get_cookies` | Cookie jar (http-only included), filterable by domain. `{ recordingId, domain? }` |
| `annotate_recording` | Adds a note (to metadata + summary). `{ recordingId, note }` |
| `rename_recording` | Changes the display title/label without moving artifact files. `{ recordingId, name }` |
| `close_browser` | Closes Chrome (and cleans up the `fresh` profile). `{ recordingId? }` |

## Web dashboard

A local web UI to **drive and inspect recordings** from the browser — a second
front-end alongside the MCP tools, built on the same engine.

```bash
npm run build
npm run ui          # serves http://127.0.0.1:4477 and opens it in your browser
```

**Control**

- **＋ Nuova registrazione** — start a capture (url, label, persistent/fresh
  profile, capture-bodies, plus advanced `channel` / `attachToPort`). Chrome opens
  and capture begins.
- **Live bar** — while a recording is active: live duration & request count, plus
  Checkpoint and Stop & save (assembles the HAR).
- **Rename** — change the display title/label for a live or saved recording
  without moving the artifact directory.
- **Delete from disk** — removes a saved recording and clears the detail view so
  stale request/cookie data is not left on screen.

**Inspect** (live *or* on-disk)

- **Sidebar**: every recording (newest first, filterable); the active one is
  flagged `REC`.
- **Overview**: metadata, hosts, checkpoints, notes, browser, bundle size, and a
  **Download** list of every artifact (`.har`, `.zip`, cookies, summary, …).
- **Requests**: filterable request table (method / status / type / url); click a
  row for the full HAR entry — headers, query, post-data, cookies, response body
  and WebSocket frames.
- **Cookies**: full jar (http-only included); values masked until you tick
  *show values*.
- **Summary**: the recording's `summary.md`.

**Hand off**

- **Download** — grab the whole file (single `.zip` or `session.har`) to your
  machine from the Overview tab.
- **Send to Claude or Codex** — copies a continuation prompt for another MCP
  conversation. Codex users can use the saved path from Overview and inspect
  with `list_requests`, `get_request`, and `get_cookies`. For large recordings
  the UI also lists the split parts (≤20 MB each), with the rejoin command.

> The dashboard is a **separate process** from the MCP server, so it owns its own
> recording engine: it fully controls the sessions **it** launches; sessions
> started via MCP show up here only once stopped (read from `.recording/`). Run
> one capture at a time on the `persistent` profile (Chrome can't share it).

Binds to `127.0.0.1` only and refuses cross-origin POSTs — the recordings hold
live session tokens and the endpoint can launch a browser, so it must never be
reachable off loopback. Set `HAR_RECORDER_UI_PORT` to change the port,
`HAR_RECORDER_UI_NO_OPEN=1` to not auto-open the browser, and `HAR_RECORDER_ROOT`
to point it at a different `.recording/` location.

## US ISM data from Trading Economics

The public-chart workflow opens each known ISM chart in Chrome, selects 10Y
and reads the series returned to the page. It requires the project dependencies
and Google Chrome. No Trading Economics API subscription or credentials are
required. Alternatively, read the 10Y responses already present in a saved HAR
by passing `--har /path/to/session.har`.

```bash
node scripts/ism-public-charts.mjs > ism-public-history.json
```

The JSON identifies the source pages, observations, and coverage for all 22
requested series. A missing public chart, blocked request, or absent HAR entry
is reported per series. Exit code 2 indicates partial results.

The standalone Node.js 18+ script requests up to 10 years of monthly history
using the [Trading Economics historical API](https://docs.tradingeconomics.com/indicators/historical/).
Set `TRADING_ECONOMICS_API_KEY` in your environment to your own API credentials.
The default user-agent identifies Chrome on macOS and can be set with
`--user-agent`.

```bash
node scripts/ism-history.mjs --years 10 > ism-history.csv 2> ism-coverage.json
```

By default the window ends in the previous calendar month. Set
`--through YYYY-MM` for a reproducible window. The CSV has one row per month,
with a headline PMI and 10 subindex columns per sector. The coverage report lists
series absent from the account catalog and months without data. Blank CSV
cells represent missing observations. Exit code 2 means the CSV was produced
with incomplete coverage. Exit code 1 means the request failed or no data was
available. Coverage depends on the series and permissions available to your
account.

## Development

```bash
npm run build       # compile TypeScript → dist/
npm run dev         # watch mode
npm test            # smoke test (MCP tool surface) + bundle-split unit test (no browser)
npm run test:e2e    # headless e2e: http-only cookies + service worker + WebSocket frames
```
