# Changelog

## 2.0.0 — 2026-12-06

This release implements `docs/DESIGN_REVIEW.md` (P0–P3).

### Data correctness
- **Ref grammar:** collection-query refs (`/api/pool/?tenant=…&name=…&cloud=…`),
  the form controller exports use, now resolve. Before, they were all dangling:
  2,940 false dangling refs on a 30.2.5 export, now 0 from config objects.
- **Identity:** objects are keyed by `Type/uuid` (or `Type/~tenant:name` when
  there is no uuid). Runtime and debug objects that reuse a config object's uuid
  no longer overwrite it, so VirtualService, ServiceEngine and the rest
  reappear.
- **Qualified-name resolution:** names are looked up in the tenant and cloud the
  ref names, then the source object's tenant, then the admin tenant, then as a
  globally unique name. Refs are now resolved, ambiguous (with candidates) or
  dangling; the resolver never guesses.
- **Load report and integrity check:** skipped objects are counted by reason and
  type; duplicate and shared-uuid counts are shown; a self-check banner appears
  if any invariant is violated.
- Blank uuids no longer merge distinct objects. Oversized or escaped type keys
  degrade instead of throwing. The source contains no control characters.

### Trustworthy findings
- Type taxonomy (configuration, runtime, events and jobs, debug, internals),
  shown as groups in the Explorer and badges throughout.
- Built-in objects are never flagged as unused. "Used" means referenced by a
  configuration object.
- Dangling severity depends on context: runtime and event sources, and refs
  into tenants absent from the export, are informational.
- Findings carry a scope, a confidence level and evidence. The new
  ambiguous-reference rule and per-rule help text explain each one. Findings can
  be copied as CSV with spreadsheet formulas neutralized.
- Secrets are masked everywhere, excluded from the search index and snippets,
  and can be revealed per object.
- Certificate dates are parsed as UTC in every time zone.

### Interaction and accessibility
- Hash router: every view has a URL, Back and Forward work, and a dropped file
  no longer navigates away. Replacing a loaded export asks first, and a bad file
  never replaces a good one.
- Three-pane Explorer: a filterable type list grouped by class, a sortable table
  with natural sort and cached orders, and an inspector with Overview,
  References, Used by, Impact and JSON tabs.
- `_ref` columns show the resolved object's name; unresolved ones are
  highlighted.
- Graph view works from any root, toggles between "depends on" and "used by
  (impact)", can hide tenant and cloud fan-out, and has a text-list
  alternative, zoom controls and keyboard-focusable nodes.
- Keyboard model (`?` shows the shortcuts): listbox type list, rows with a
  roving tab stop, sort headers as buttons, `/` and `g`-prefixed view
  shortcuts. The filter box keeps focus and the table keeps its scroll position
  while updating.
- Unicode-aware search (NFKC folding, any script); long uuids and FQDNs are
  findable; snippet highlighting stays aligned. The index is built in idle time
  after load.

### Scale and quality gates
- `#/selftest` (18 checks on generated data) and `#/perf`, both driven headless
  by `tools/run-browser.mjs`.
- Deterministic generator (`tools/gen-export.mjs`), property test over its
  intended ref targets, mutation tests for every hygiene rule, a time-zone
  matrix, robustness tests, and static source checks (CSP, innerHTML allowlist,
  no persistence or network APIs).
- Sanitizer (`tools/sanitize-export.mjs`) and a golden corpus with manifests,
  plus a 5% dangling canary.
- GitHub Actions: Node 20 and 22, golden-manifest check, headless self-test,
  non-blocking perf report.

### Breaking (for code that imports the module)
- Edge `to`/`from`, search `index.keys`, and finding subjects are node keys
  (`Type/uuid`), not bare uuids. `RefGraph.canonicalize()` maps a bare uuid to
  a key. `types()` entries include `cls`.

## 1.x
- Single-file analyzer with streaming scanner, graph, hygiene and global search
  (see git history).
