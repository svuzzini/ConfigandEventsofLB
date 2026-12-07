# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Avi Config Analyzer — a **single self-contained HTML file** (`avi-analyzer.html`)
that parses a VMware Avi (NSX ALB) controller configuration export (one large
JSON object keyed by object type) entirely in the browser and presents it as an
object graph: inventory, three-pane object explorer with inspector, global
search, dependency/impact graph, hygiene findings. Zero install: open the file
via `file://`, drop the export on it. No build step, no dependencies, no
network — a strict CSP (`default-src 'none'`) makes requests impossible; keep it
that way (a test pins the exact policy).

`docs/DESIGN_REVIEW.md` is the design of v2 and the rationale for the
invariants below. `legacy/avi_config_inspector.html` and `docs/CODE_REVIEW.md`
are historical.

## Commands

```bash
npm test                                   # node --test tools/tests/*.test.mjs (Node >= 20, no installs)
node --test tools/tests/resolver.test.mjs  # single suite
npm run selftest                           # #/selftest in headless Chrome (Node >= 22)
npm run perf                               # #/perf at 50k objects in headless Chrome
PERF=1 npm run perf:node                   # Node perf budgets (opt-in)
npm run golden                             # regenerate examples/golden/*.manifest.json — review the diff
node tools/gen-export.mjs --objects 50000 --defects   # synthetic export, no real data
node tools/sanitize-export.mjs in.json out.json       # anonymize a real export for the golden corpus
node tools/run-browser.mjs --load export.json         # load a file headless, print counts-only diagnostics
```

There is no build. The HTML file is the source of truth; `tools/extract-app.mjs`
pulls the inline module (`id="app"`) out of it and imports it via a data: URL so
tests run against the exact shipped code. The UI half is gated behind
`typeof document !== 'undefined'` — keep new UI code inside `boot()`. Do not
write the literal opening tag of that script anywhere else in the file (the
extractor would match it).

## Architecture (all inside avi-analyzer.html, in order)

- **refs** — the single home for `*_ref` parsing. Five forms: collection+query
  `/api/pool/?tenant=t&name=n&cloud=c` (what exports use), item path,
  item+fragment, item+query, bare name. Query values are form-encoded (`+` is a
  space; the literal reading is kept as `nameAlt`). Never parse refs elsewhere.
- **identity** — node key = `Type/uuid`, or `Type/~tenant:name` without a uuid.
  Uuids are NOT unique across types (runtime/debug mirrors reuse them), so
  nothing is keyed by bare uuid; `byUuid` is multi-valued and
  `canonicalize(uuid)` prefers the config object.
- **taxonomy** — `classifyType()`: config | runtime | operational | debug |
  system, by name pattern plus an override map; unknown types are config.
  `isBuiltin()` flags System-*, Default-Cloud, Default-Group, global/management
  VRFs, admin.
- **redaction** — `isSensitiveKey`, `isBlob`, `scrub`. Secrets are masked in
  every view, never indexed, never in snippets; reveal is per object on request.
  Table columns never pick sensitive fields.
- **time** — `parseAviTime`: Avi's `YYYY-MM-DD HH:MM:SS` is UTC. Never hand it
  to `new Date()` directly (engines read it as local time).
- **ConfigScanner / scanBlob** — streaming depth-counting slicer; each array
  element's exact range goes to native `JSON.parse`. Transient memory is
  O(largest object). Do NOT replace with whole-file `JSON.parse` or a JS
  tokenizer. Oversized/garbled keys and non-object elements are counted, not
  thrown.
- **RefGraph** — two-phase: `addObject()` stashes edge specs, `resolve()`
  resolves each: uuid (typed ref picks its own type), then **qualified name**:
  tenant/cloud from the ref, else the source object's tenant (and its cloud as
  a tie-break) → admin tenant → globally unique name. Edge states are
  `resolved` (with `resolvedBy`), `ambiguous` (with `candidates`) or
  `dangling` — never a guess. A duplicate object supersedes the earlier copy's
  edges. `dependencyGraph(root, {direction, skipFields, classes})`,
  `impactOf()` (incoming, config only, tenant/cloud edges skipped).
- **Dataset** — raw slice per node key, parsed on demand; honest `report`
  (seen / indexed / skipped by reason and type); cached sort orders
  (`orderIndex`), shared column-value builds, `cell()` shows a `_ref` column as
  the resolved target's name; `selfCheck()` invariants shown as a banner when
  violated.
- **hygiene** — pure rules with `scope` (config vs nonconfig), `confidence`,
  `evidence`. "Used" means referenced by a config object; built-ins are never
  unused; dangling from runtime/events, or into a tenant absent from the export,
  is info. Exact counts, at most `MAX_EXEMPLARS` findings per rule.
- **search** — Unicode inverted index (NFKC + lower-case, `\p{L}\p{N}` tokens,
  long tokens also indexed by parts), built once in idle time after load.
  Queries scan the vocabulary only, AND terms, literal (never regex-compiled
  except as an escaped literal for snippet offsets on length-changing text).
- **generator** — `generateExport()`: deterministic synthetic exports with
  recorded intents and expected findings; feeds tests, `#/perf`, `#/selftest`.
- **ui** — vanilla DOM in `boot()`. One route object mirrored in
  `location.hash` (`#/explorer/<Type>?q=&sort=&dir=&page=&sel=<key>&itab=`);
  Back/Forward work. Each view mounts once and updates regions; never rebuild
  a focused input or a scrolled table. `el()` builds text nodes; the ONLY
  `innerHTML` is the JSON highlighter (`setHighlightedJson`, escaped first).

## Invariants

- **Correctness first**: a resolver/taxonomy/rule change must keep the property
  test (generator intents) and the golden manifests green. If a manifest
  changes, the diff is reviewed, not rubber-stamped. CI's canary fails if more
  than 5% of a golden export's refs dangle from config objects.
- **Version tolerance**: objects are open bags read via `getString`/`getBool`;
  unknown fields flow through untouched. Mark schema guesses `// ASSUMPTION`.
- Parse paths degrade (skip, count, return null) rather than throw; scanner
  errors carry a character `offset`, shown in plain language.
- Everything is bounded: pagination, `MAX_GRAPH_NODES`/`MAX_GRAPH_DEPTH`,
  `MAX_EXEMPLARS`, `MAX_SEARCH_RESULTS`, a 2 MB cap on highlighting. Any new
  view needs an answer for "what happens at 100k items".
- Lookups keyed by data use `Map` / `Object.create(null)` — a type called
  `constructor` is ordinary data.
- No control characters in the source; no persistence, network or dynamic-code
  APIs (`tools/tests/static.test.mjs`).
- Bump `APP_VERSION` and `package.json` together (a test checks), and add a
  CHANGELOG entry. Release steps: `docs/RELEASE_CHECKLIST.md`.
- Golden exports come from real controllers via `tools/sanitize-export.mjs`;
  never commit an unsanitized export.
