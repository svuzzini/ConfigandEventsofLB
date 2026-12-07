# Avi Config Analyzer

Explore a VMware Avi (NSX ALB) controller configuration export as a **queryable
object graph**: inventory rollups, a three-pane object explorer with an
inspector, global search, dependency and impact graphs, and config-hygiene
findings you can trust.

**Zero install, 100% client-side.** The entire application is one file:

> **[`avi-analyzer.html`](avi-analyzer.html)**: double-click it (or open it via
> `file://`) in any modern browser, then drop your configuration export on it.
> No export handy? Click **Explore a generated demo export**.

No server, no build step, no npm, no CDN. The page's Content-Security-Policy
(`default-src 'none'`) makes network requests impossible, so the configuration
never leaves the machine. The browser enforces this; it isn't just a promise.

## What it does

```
 drop file ──► streaming scanner ──► resolver ──► views
              (one object at a      (Type/uuid nodes;  Inventory · Explorer + inspector ·
               time, raw slice       qualified-name     Search · Graph (depends on / impact) ·
               kept per object)      ref resolution)    Hygiene
```

- **References resolved the way the controller does.** Refs use the controller's
  `/api/pool/?tenant=admin&name=web&cloud=c1` form. A ref is resolved by uuid,
  then by name, looking in the tenant and cloud it names, then in the source
  object's tenant, then in the admin tenant. When several objects match and
  nothing tells them apart, the ref is shown as **ambiguous** and never guessed.
  Runtime and debug objects share their config object's uuid, so objects are
  identified by `Type/uuid`.
- **Findings with context.** Each type is classified as configuration, runtime
  state, events and jobs, debug, or controller internals. Hygiene defaults to
  configuration findings. Built-in objects (`System-*`, `Default-Cloud`, …) are
  never flagged as unused. Every finding says why it fired, how confident it is,
  and which reference is the evidence.
- **Secrets stay hidden.** Passwords, keys and tokens are masked in every view,
  never searchable, and never appear in snippets. You can reveal them per object
  on request.
- **Honest loading.** The load report counts every object read and every object
  skipped, with the reason (for example, 185 `SystemDefaultObject` entries with
  neither name nor uuid). An integrity self-check runs after each load, and a
  banner appears if anything doesn't add up.
- **Links and keyboard.** Every view has its own URL, so Back and Forward work
  and you can copy the address to share a view. Press `?` for shortcuts: `/`
  searches, `g` then `e` opens the Explorer, arrow keys and Enter move through
  types and rows, and Esc closes the inspector.

## Limits

Everything lives in tab memory: about 3–4× the file size, plus ~14 bytes per
indexed token for search. Measured in headless Chrome with a generated 50k-object
(18 MB) export: ingest 0.8 s, search index 1.0 s in idle time, warm search under
10 ms, about 250 MB heap. Exports up to a few hundred MB are comfortable. Around
500–800 MB the tab will hit browser heap limits. At that size you want a local
server with a disk store again; that design is in this repo's git history.

Reference resolution follows Avi's tenant and cloud scoping. Two parts are
ASSUMPTIONS, documented in `docs/DESIGN_REVIEW.md`: the admin-tenant fallback,
and which types count as runtime or internal. A multi-tenant export is the best
way to validate them.

## Development

The HTML file is the source of truth. The tests extract its inline module and
run against the exact code the browser executes:

```bash
npm test            # unit, property, golden and static tests (Node >= 20, no installs)
npm run selftest    # the built-in #/selftest page in headless Chrome (Node >= 22)
npm run perf        # the #/perf page at 50k generated objects
```

- `examples/golden/`: sanitized real exports plus their manifests. Run
  `npm run golden` after an intended change and review the diff.
- `tools/sanitize-export.mjs`: anonymizes a real export for the golden corpus.
- `tools/gen-export.mjs`: deterministic synthetic exports, with planted defects
  if you ask for them.
- `docs/DESIGN_REVIEW.md`: the v2 design and its rationale.
  `docs/RELEASE_CHECKLIST.md`: release steps. `CHANGELOG.md`: version history.
