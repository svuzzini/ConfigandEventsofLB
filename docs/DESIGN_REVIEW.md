# Avi Config Analyzer — 5-Loop Design Review, Design Guide & Implementation Plan

**Subject:** `avi-analyzer.html` (2,209 lines, the successor to `legacy/avi_config_inspector.html`)
**Date:** 2026-12-06 · **Baseline:** commit `7906b67`, `npm test` 37/37 green
**Panel (roles, not affiliations):** staff software engineer (correctness and readability), software architect (structure and scale), JSON/data-format expert (grammar, identity, encoding), Avi domain reviewer, product/accessibility designer, quality/performance engineer. An independent reviewer read the code without seeing this panel's conclusions; where both found the same defect it is marked **⇄ converged**.

---

## 0. How this review was done (evidence, not opinion)

| Probe | What was run | Result |
|---|---|---|
| Real export | `~/Downloads/avi_config.json` (3.0 MB, 153 keys, 84 non-empty types, 1,514 objects, controller 30.2.5) through the exact shipped module via `tools/extract-app.mjs` | 45 ms ingest; data-model defects below |
| Fix experiment | Same export through a copy with only the `API_PATH` regex patched | dangling 2,940 → 58; exposes the next defect (§Loop 1) |
| Synthetic scale | 100,102 objects / 25.1 MB generated in-page with real-world ref grammar, loaded through the real file input in a browser | 541 ms load; UX defects below |
| Independent review | Fresh reviewer, 95 MB / 100k objects plus edge-case inputs | 16 findings, top 2 converge with this panel |
| Micro-bench | Sort comparator at 10k / 100k rows | 11 ms / 141 ms per re-sort; `Intl.Collator` **not** faster (a panel hypothesis we dropped) |

Evidence tags: **[M]** measured by the panel · **[R]** reproduced by the independent reviewer · **[C]** established by code reading only.

---

## 1. Verdict

**The engine is strong; the data model is wrong for real controller exports.** The streaming scanner (25 MB in 0.54 s in the browser), the bounded-everything discipline, the strict CSP and the XSS-safe DOM construction are all worth keeping as they are. But three defects compound in the identity and reference layer. On the export this tool exists for, the analyzer:

* omits **VirtualService** and **ServiceEngine** from the Explorer, and the Relationships tab finds no virtual services (`allOfType('VirtualService')` = 0) **[M]⇄**
* shows **another type's JSON** for Network (VIMgrNWRuntime), Cloud (CloudRuntime) and ServiceEngineGroup (UpgradeStatusInfo) rows **[M]⇄**
* reports **2,940 "critical" dangling references, all false**, plus false "orphaned pool" and "unused" findings **[M]⇄**
* once the obvious one-line fix is applied, resolves **703 of 706 cloud-qualified references to the wrong cloud** **[M]**

**Root cause is process, not just code:** the test fixture uses a ref grammar (`//ctrl/api/<type>/<uuid>#name`) that real configuration exports don't use (`/api/<type>/?tenant=…&name=…&cloud=…`). It also has no runtime objects sharing uuids with config objects. That is how 37/37 tests stay green while the product is wrong.

### Scorecard (1 = poor, 5 = excellent)

| Dimension | Today | Target | Driver |
|---|---|---|---|
| Data correctness on real exports | **1** | 5 | Loop 1 |
| Precision of findings | **1** | 4.5 | Loop 2 |
| Performance and scale | 4.5 | 5 | Loop 4 |
| Security and privacy | 4 | 5 | Loops 2, 5 |
| Interaction quality | 3 | 4.5 | Loop 3 |
| Accessibility | 2 | 4 | Loop 3 |
| Test realism and coverage | 2 | 4.5 | Loops 1, 5 |
| Maintainability | 4 | 4.5 | Loop 4 |

---

## Loop 1 — Correctness of the object model
**Lead lens:** JSON expert + staff engineer. **Question:** does the graph faithfully represent the file?

### Critique

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| L1-1 | **S0** | `parseRef` cannot read the collection-query form `/api/pool/?tenant=admin&name=p&cloud=c`. The `API_PATH` regex (line 277) requires a path segment after the type, so `objectType` is undefined. The name resolver (line 644) needs a type, so the edge dangles. This is the form controller exports use. | 0 of 5,781 edges resolved by name; 2,940 dangling (51%); the VS has 16 of 17 refs dangling **[M]⇄**. Synthetic 100k: 260,101 / 260,101 dangling **[M]** |
| L1-2 | **S0** | Identity is the bare uuid (lines 598–617, 921). Runtime, debug and status objects reuse their config object's uuid. A later type overwrites the node *and* the raw slice. `byType` keeps the first type's list, so the type list shows rows whose content belongs to another type. | 720 objects overwritten: Network←NetworkRuntime/VIMgrNWRuntime (352/350), DebugVirtualService←VirtualService, ServiceEngineGroup←UpgradeStatusInfo, Cloud←CloudRuntime, … The header says 1,327 objects, the inventory says 607, and 71 types are listed instead of 81 (84 non-empty minus 3 that are entirely identity-less) **[M]⇄** |
| L1-3 | **S0** (latent; exposed by fixing L1-1) | Name fallback ignores `tenant=` and `cloud=` (line 611 keys on `type+name` only, first writer wins). Avi names are unique per tenant, and per cloud for cloud-scoped types (VrfContext `global` exists in 3 clouds here). | After the regex fix: 703 / 706 cloud-qualified edges → wrong cloud, e.g. VS `vrf_context_ref` wants `global@vCenterCloud` and gets `global@Default-Cloud` **[M]⇄** |
| L1-4 | S2 | Objects without identity are dropped silently; nothing in the UI says 187 objects were skipped. | 185 SystemDefaultObject + 2 others **[M]** |
| L1-5 | S2 | `uuid: ""` passes `??` (line 598), so distinct objects with empty uuids collapse into one node while `objectCount` counts both. | **[R]** |
| L1-6 | S3 | `SEP` is a literal NUL byte (line 570). The HTML parser turns it into U+FFFD, so the browser and the Node tests run different code. This breaks the "tests run the exact shipped code" invariant. | 1 literal NUL in the file **[M]**, spec behavior **[R]** |
| L1-7 | S3 | Scanner key handling: top-level keys over 4,096 chars throw instead of degrading, and escaped characters in top-level keys are garbled (the decode branch at 507 never runs). | **[R]** |

### Design improvements (Identity and Reference Model v2)

1. **Composite identity.** Node key = `Type/uuid` (or `Type/~name:<tenant>:<name>` when uuid is absent or empty). `/` cannot occur in a type name. The key doubles as the deep-link path in Loop 3, and it replaces the NUL `SEP`.
2. **uuid index becomes multi-valued.** `byUuid: uuidVariant → key[]`. A ref carrying both uuid and type filters by type. A bare uuid prefers the *config* class (Loop 2 taxonomy), then reports `ambiguous`.
3. **One ref grammar, all forms, tested as a table:**

   | Form | Example |
   |---|---|
   | collection + query (export default) | `/api/pool/?tenant=admin&name=web&cloud=c1` |
   | item path | `/api/pool/pool-1a2b` |
   | item + fragment name (`include_name`) | `https://ctrl/api/pool/pool-1a2b#web` |
   | item + query | `/api/vsvip/vsvip-1?name=v&tenant=t` |
   | bare name | `admin` |

4. **Qualified resolution ladder.** The first rung with exactly one candidate wins:
   `(type, tenant, cloud, name)` → `(type, tenant, name)` → `(type, "admin", cloud?, name)` *(ASSUMPTION: admin-tenant objects are shared; validate with a multi-tenant export)* → `(type, name)` only if globally unique → otherwise **ambiguous**.
   Missing qualifiers default to the *source object's* tenant and cloud.
5. **Three edge states, not two:** `resolved (uuid | qualified-name | unique-name)`, `ambiguous (n candidates)`, `dangling`. Ambiguity is surfaced, never guessed.
6. **Ingest accounting and a runtime self-check.** After `resolve()`, assert `graph.size === objectCount`, `Σ inventory.byType === objectCount`, "every non-empty export key appears as a type", and "every node's raw slice came from its own type". On violation, show a warning banner instead of silently wrong views. Report `skippedNoIdentity`, `skippedNonObject`, `uuidShared`, `ambiguousRefs` and `unknownRefForms`.

### Test plan — Loop 1
* **Ref-grammar table test**: every form above, plus percent-encoded names and names containing `#`, `&`, `?`, `=`, and empty or missing qualifiers.
* **Regression tests**, one minimal repro per defect: L1-1 (query form resolves), L1-2 (uuid shared by Network/NetworkRuntime keeps both, each with its own raw slice), L1-3 (same name in three clouds resolves per cloud), L1-5, L1-6 (no control characters in the source: `assert(!/[\x00-\x08]/.test(html))`).
* **Seeded property test** (zero-install, hand-rolled PRNG): generate exports with shared uuids across types and duplicate names across tenants and clouds. Invariant: every generated ref resolves to the object the generator intended, or to `ambiguous` where the generator made it ambiguous. Never to the wrong object.
* **Golden real-export test** (via the sanitizer, Loop 5): VirtualService and ServiceEngine present, `graph.size === 1,327`, dangling ≤ 58 with each one explained, 0 wrong-cloud resolutions.
* **Exit criteria:** all of the above green, and the scorecard for "data correctness" re-measured on the real export.

**What Loop 1 exposed:** a correct graph still produces untrustworthy findings. After the regex fix, all 10 remaining "unused health monitor" findings are built-in `System-*` monitors, and 2,450 of the original 2,940 dangling edges came from one runtime type (`VIMgrNWRuntime`).

---

## Loop 2 — Domain semantics and trust in findings
**Lead lens:** Avi domain reviewer + JSON expert. **Question:** if the tool says "critical", is it?

### Critique

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| L2-1 | S1 | No object taxonomy. Config, runtime (`*Runtime`, `VIMgr*`, `*StateInfo`), debug (`Debug*`), event and operational (`Alert`, `JobEntry`, `UserActivity`) and system types are treated alike, in the Explorer, the graph and the hygiene rules. | A draft name-pattern classifier tags 26 of 84 types / **995 of 1,514 objects** as non-config. It also misfiled `BotMapping`, which shows an override table is required **[M]** |
| L2-2 | S1 | Built-in objects are flagged as hygiene problems. | All 11 health monitors are `System-*`. Pre-fix, 231 findings targeted `System-*` objects **[M]** |
| L2-3 | S1 | "Dangling" is always *critical*. Partial or tenant-scoped exports and runtime objects dangle legitimately, so severity has to depend on the source and target classes. | Synthetic: 280,201 findings, all false **[M]** |
| L2-4 | S1 | Secrets are displayed in full, indexed for search, and shown in snippets: `AuthToken.key`, `User.password`, `CloudConnectorUser.private_key`, `SSLKeyAndCertificate.key`, `BackupConfiguration.backup_passphrase`, `Cloud.vcenter_configuration.password`. Some are encrypted, but not all (`AuthToken.key` is plain base64). | **[M][R]** |
| L2-5 | S2 | The search tokenizer is ASCII-only (`[a-z0-9]`). Non-Latin names are unsearchable, and `über` becomes `ber`, which matches "number". | **[R]** |
| L2-6 | S2 | Tokens over 64 chars are dropped from the index, so uuids like `applicationpersistenceprofile-b8b5…` (8 in this export) return 0 hits on a full-uuid search. | **[M]⇄** |
| L2-7 | S2 | Certificate `not_after` (`"2035-10-21 20:26:47"`, UTC) is parsed as *local* time, and this format is not guaranteed across engines. | **[C]⇄** |
| L2-8 | S3 | Prototype-key lookups crash: a type named `constructor` or `toString` makes `TYPE_COLORS[key]` return a function, and `yiq()` throws. | **[R]** |
| L2-9 | S3 | Snippet offsets come from `toLowerCase()` text, whose length can change (`İ`), so the wrong span gets highlighted. | **[R]** |

### Design improvements
1. **Type taxonomy** (pattern-discovered, not schema-hardcoded): classes `config | runtime | operational | debug | system`. A small pattern table plus an explicit override map (e.g. `BotMapping → config`), and an `unclassified` bucket that renders as config. The classes drive the sidebar grouping, the Explorer default (config expanded, others collapsed), graph edge filtering and rule scope.
2. **Built-in detection:** `System-*` names, plus `Default-Cloud`, `Default-Group` and the per-cloud `global`/`management` VrfContexts. Built-ins get a badge; rules skip them or demote them to `info`.
3. **Findings contract v2:** `{ruleId, severity, confidence, subject, rationale, evidenceEdges[]}`. Dangling severity: `config→config` = critical; involving runtime, operational or debug = info, hidden by default. A *tenant-scoped export* toggle demotes cross-tenant dangling refs.
4. **Redaction registry:** key patterns (`password|passphrase|secret|private_key|salt|^key$|_key$|token`, and base64 cert/key blobs). Matching values are masked in the detail view and snippets, excluded from the search index (which also saves index memory, Loop 4), and revealed per field on explicit click.
5. **Unicode-aware tokenizer:** `\p{L}\p{N}` with NFKC case folding. Index tokens up to 128 chars plus their `-` and `.` sub-parts. Compute snippet offsets on the original string with a case-insensitive search that does not change lengths.
6. **Timestamps:** normalize Avi `YYYY-MM-DD HH:MM:SS` to ISO 8601 UTC before calling `Date`.
7. **Prototype safety:** `Map` or `Object.create(null)` for every lookup keyed by data.

### Test plan — Loop 2
* **Table-driven rule tests:** each fixture yields an *exact* expected findings list. Precision matters as much as recall.
* **Mutation tests** on the golden export: delete the pool → exactly one new critical (`VS.pool_ref` dangling); point a VS at `System-Default-Cert` → one `default-certificate-in-use`; disable the VS → one info.
* **Precision gate:** on a healthy controller export, *0 critical findings* and *0 findings on built-ins*.
* **Redaction tests:** no secret value appears in (a) the index vocabulary, (b) snippets, or (c) the rendered detail text. Assert by scanning for the fixture's known secret strings.
* **Unicode search tests:** `日本`, `über`, `İstanbul` and a 90-char FQDN.
* **Timezone tests:** run the date suite under `TZ=UTC`, `TZ=America/Los_Angeles` and `TZ=Asia/Kolkata` (Node honors `TZ`).

**What Loop 2 exposed:** findings can now be trusted, but getting to them is slow. The Explorer fights the user: focus loss, scroll jumps, no keyboard path, and no way back.

---

## Loop 3 — Interaction design and accessibility
**Lead lens:** product/accessibility designer + staff engineer. **Question:** can an on-call engineer get from symptom to cause fast, by keyboard, without losing their place?

### Critique (all browser-verified unless marked)

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| L3-1 | S1 | **Filter input loses focus** 150 ms after a typing pause. The whole pane is rebuilt (lines 1506–1515; Relationships rebuilds all of `main`, line 1796), so the user's next keystrokes are lost. | `activeElement` = BODY after the debounce **[M]⇄** |
| L3-2 | S1 | **Scroll jumps to the top** when you expand a row, because the table is re-created. | `scrollTop` 600 → 0 **[M]** |
| L3-3 | S1 | **Explorer is mouse-only.** Type items, sort headers and rows are click-only. The graph nodes and the Relationships list are also mouse-only. | 0/7 items, 0/5 headers, 0 rows focusable **[M]⇄** |
| L3-4 | S1 | **No navigation history.** No URL state, and browser **Back leaves the app and discards the parsed dataset**. Ref-hopping across types (the core workflow) cannot be undone. | `location.hash` empty; no `pushState`/`popstate` **[M][C]** |
| L3-5 | S2 | The **name filter persists across type switches**: "0 of 20,000 objects — No objects match 'pg-1'" reads as missing data. | Screenshot **[M]** |
| L3-6 | S2 | **Lexical sort:** `vs-0, vs-1, vs-10, vs-100, …`. `cmpVals` is also non-transitive on mixed numeric and text values. | Screenshot **[M]**, `9 < 10 < "1a" < 9` **[R]** |
| L3-7 | S2 | Dropping a file anywhere except the dropzone makes the browser open the JSON and **discard the session**. "Load another file" discards without confirming. | No window-level `dragover`/`drop`, no `beforeunload` **[C]** |
| L3-8 | S2 | The type list has no filter or grouping (71–150 types in one scroll), and the sort column carries over when a type is opened from the treemap (line 1422). | **[C]⇄** |
| L3-9 | S2 | The detail view is inline inside a 66vh scroll box, and the JSON is clipped horizontally at common widths. There is no "impact" (reverse dependency) view, which is the question asked before every change: *what breaks if I touch this?* | Screenshot **[M]** |
| L3-10 | S3 | Dependency graphs fan out into Tenant and Cloud through `tenant_ref`/`cloud_ref` edges, adding noise to every chain. Graph roots are limited to VirtualServices. | **[C]** |

### Design improvements
1. **Explorer as three panes** at ≥ 1200 px — *types | table | inspector* — with the inspector as a bottom drawer on narrow widths. The table keeps its scroll position, and the inspector scrolls independently.
2. **Type sidebar:** a filter box, groups by taxonomy class (Config open, others collapsed), counts, a built-in badge, and listbox semantics (`role=listbox/option`, arrow keys, type-ahead).
3. **Table:** render the shell once and replace only `<tbody>`, which fixes L3-1 and L3-2 at the root. Rows use roving tabindex (`j`/`k`, Enter opens the inspector). Sort headers are `<button>`s inside `<th>` with `aria-sort`. Use natural sort (`Intl.Collator({numeric:true})`) with nulls last. Reset or scope the filter per type and show it as a removable chip.
4. **Inspector tabs:** *Overview* (key fields, tenant, cloud, class, built-in) · *References* (outgoing and incoming grouped by field, each badged resolved / ambiguous / dangling) · *JSON* (fold and unfold, copy, redaction) · *Impact* (reverse BFS to every VirtualService affected).
5. **Router:** `#/explorer/<Type>?q=&sort=&dir=&sel=<Type/uuid>`, `#/search?q=`, `#/graph/<key>?dir=deps|impact`. Every navigation pushes history, so Back and Forward work inside the app and the dataset survives. A `beforeunload` guard applies while a dataset is loaded.
6. **Window-level drop overlay:** "Drop to replace the current export". Replace-confirm on "Load another file".
7. **Relationships:** a root picker for any type (search-backed), a *Dependencies ↔ Impact* toggle, and an edge filter that hides `tenant_ref`/`cloud_ref` by default. A keyboard-navigable node list mirrors the SVG as the accessible alternative.
8. **Keyboard map:** `/` search · `g e`/`g s`/`g r`/`g h` tabs · `j`/`k` rows · Enter open · Esc close inspector · `?` shortcut sheet.

### Test plan — Loop 3
* **In-page `#selftest` route.** This reuses the `#perf` route pattern from this workspace's YAML_JSON_Inspect project, and needs zero installs. It generates a seeded fixture and loads it through the real input, then asserts:
  * focus is retained after the debounce
  * `scrollTop` is retained after expand
  * the filter resets on type change
  * natural order `vs-2 < vs-10`
  * Back and Forward restore the type, filter and selection
  * every type, header and row is reachable by Tab or arrow keys
  * Enter opens the inspector

  It renders a PASS/FAIL table into the DOM, and runs headless in CI with `chrome --headless --dump-dom 'file:///…#selftest'`.
* **Manual accessibility pass** (each release): full VoiceOver walkthrough; contrast check in light and dark themes; 200% zoom.
* **Task-based usability script with targets:**
  * "Which virtual services break if I delete pool X?" — ≤ 3 interactions
  * "Open the VsVip behind VS Y and go back" — ≤ 4 keystrokes
  * "Find every object in cloud Z with a dangling config ref" — ≤ 4 interactions

**What Loop 3 exposed:** L3-1, L3-2 and L3-6 share one cause, the "rebuild the whole view" render model. That is an architecture problem, not a widget problem.

---

## Loop 4 — Architecture and performance at scale
**Lead lens:** architect + performance engineer. **Question:** does the structure keep the fixes cheap and the budgets green at 100k objects and beyond?

### Measured baseline

| Metric | Result | Source |
|---|---|---|
| Ingest 25 MB / 100k objects (browser, main thread) | 541 ms | [M] |
| Ingest 95 MB / 100k objects | 1.0 s | [R] |
| Open a 40k-row type / expand a row | 10 ms / 34 ms | [M] |
| Search index, first build | 0.8–1.45 s; **+320 MB heap** at 95 MB | [M][R] |
| Search after the index is built | 30–79 ms | [M][R] |
| Hygiene report | 30–49 ms | [M][R] |
| Full re-sort on **every** row click or page flip | 141–168 ms at 100k rows | [M][R] |

### Critique
* **Render model.** Every interaction clears `$main` or the pane and rebuilds it. This is the root cause of L3-1, L3-2 and the repeated full sorts.
* **Derived data is not memoized.** The filter and sort are recomputed from scratch on each render. Column-value builds are not de-duplicated while in flight, so a filter typed during a build starts a second build and stale rows can land last **[R]**.
* **Index memory is about 3.4× the file**, because postings are boxed number arrays and base64 blobs and secrets get tokenized. Together with the raw slices, that caps the "few hundred MB" claim.
* **The index builds lazily on first search,** so the user pays 1–1.5 s exactly when they are in a hurry.
* **Good structure to preserve:** pure core functions exported for tests, UI gated behind `boot()`, and bounded views everywhere.

### Design improvements
1. **Tiny store + render regions (no framework).** One `state` object, `dispatch(action)`, and region renderers (`shell`, `sidebar`, `tableBody`, `inspector`, `status`) that update only when their slice of state changes. Inputs are never re-created while focused.
2. **Memoized derived views.** `orderIndex(type, col, dir)` returns a `Uint32Array`, computed once, so later page flips cost ~0. A filter result is cached per `(type, query)`. In-flight column builds are de-duplicated by promise, the way `searchIndex()` already does it.
3. **Idle-time index build.** Start it in `requestIdleCallback` chunks right after ingest. It is cancellable when a new file is loaded, and the status bar shows "Search ready".
4. **Index diet.** Freeze postings to `Uint32Array` in `finalize()`. Skip redacted fields and values over 512 chars of base64. Cap distinct tokens per object. Target ≤ 1.5× file size, *measured*.
5. **Module order inside the one file:** `refs → identity → scanner → resolver/graph → taxonomy → redaction → dataset → hygiene → search → store → views`. Exports stay stable for tests.
6. **Robustness.** The scanner degrades instead of throwing (skip a type with a warning). Escaped keys are decoded correctly. A heap pre-flight warns when `file × 4.5` exceeds a safe budget (`navigator.deviceMemory`-aware).
7. **Deliberately not now: a Web Worker.** The yielding main-thread ingest is 1 s at 100 MB. A worker would need `worker-src blob:` in the CSP plus message plumbing. Revisit if p95 input latency during ingest exceeds 100 ms at 300 MB.

### Test plan — Loop 4
* **`tools/gen-export.mjs --objects N --seed S`**: deterministic, real-world ref grammar, shared uuids, multi-cloud names. One generator serves the property tests, the perf tests and the self-test.
* **Perf budgets** (`node --test`, 100k objects / ~100 MB). Measured, then gated at about +20% over the measured value:

  | Stage | Budget |
  |---|---|
  | Ingest + resolve | ≤ 1.5 s |
  | Index | ≤ 1.0 s |
  | Search p95 | ≤ 100 ms |
  | Hygiene | ≤ 200 ms |
  | Cached re-sort | ≤ 5 ms |
  | Heap delta | ≤ 2.5× file size |

* **Browser `#perf` route:** the same numbers plus interaction latencies — row expand ≤ 50 ms, first sort ≤ 300 ms, cached sort ≤ 16 ms, keystroke-to-paint ≤ 50 ms.
* **Race test:** start a column sort, type a filter mid-build, and assert one build and the final rows match the final state.

---

## Loop 5 — Production quality, security and release engineering
**Lead lens:** staff engineer + quality engineer. **Question:** what process stops the next S0 from shipping behind green tests?

### Critique
* **Fixture realism is the single biggest risk.** The only sample has none of: query-form refs, shared uuids, multi-cloud duplicate names, runtime types, or `System-*` built-ins.
* **No CI.** The repo has a GitHub remote (`svuzzini/ConfigandEventsofLB`), but nothing runs `npm test` on push.
* **The docs encode the bug.** CLAUDE.md says refs resolve "uuid-first with a name fallback for schema drift". For configuration exports, *qualified-name resolution is the primary path*.
* **Security is good but relies on review discipline.** No `innerHTML` with data today, but nothing enforces it. CSP cannot block navigation, so an injection would become an exfiltration path **[R]**.

### Design improvements
1. **Sanitizer → golden corpus.** `tools/sanitize-export.mjs` deterministically maps names, uuid bodies and IPs to stable pseudonyms. It preserves the `System-*` and built-in names, uuid type prefixes, and every ref form (parse → map → re-emit). It replaces redaction-registry values with `REDACTED`. Commit sanitized exports for each controller line you can obtain (e.g. 20.x, 22.x, 30.2.5) under `examples/golden/`.
2. **Golden manifest per export:** expected per-type counts, edges, dangling (by class), ambiguous count, and a hygiene summary. Tests assert the manifest, and updating it is a reviewed diff.
3. **Runtime self-check banner** (from Loop 1) as defense in depth: the app tells the user when its own invariants fail.
4. **Security rails as tests:**
   * a static test that allowlists every `innerHTML =` site (`highlight()` output or `''` only)
   * a test that the CSP meta is unchanged
   * no `localStorage`/`IndexedDB` persistence of export data
   * `<meta name="referrer" content="no-referrer">`
5. **CI** (GitHub Actions, no npm installs): Node 20 and 22 `npm test`; headless Chrome `#selftest`; perf budgets as a non-blocking report on shared runners, blocking locally before release.
6. **Docs and release:**
   * correct the CLAUDE.md invariants
   * add a CHANGELOG and an app version in the footer
   * README "where it falls over" gets the measured memory multiplier
   * a release checklist: golden tests, self-test, manual accessibility pass, smoke test on one real export
   * "Copy diagnostics" button (counts and timings only, never names)

### Test plan — Loop 5
* **Sanitizer tests:** no original non-built-in name, uuid body or IP from the source appears anywhere in the output; ref graph shape is identical before and after (edge count, dangling count, per-type counts).
* **Golden suite** per committed export, plus a **canary:** CI fails if a fixture's dangling ratio exceeds 5%. A 51% dangling ratio would have caught L1-1 on day one.
* **Release gate:** all suites green, self-test PASS, accessibility checklist signed off.

---

## 2. Final design guide (the reference to build against)

### 2.1 Principles
1. **Correct before clever.** A wrong edge is worse than a missing feature. Ambiguity is shown, never guessed.
2. **Honest counts.** Every number on screen reconciles: what was skipped, merged, ambiguous or capped is always stated.
3. **Local and private by construction.** The CSP forbids the network; secrets are masked by default; nothing persists.
4. **Bounded everywhere.** Every view answers "what happens at 100k items?"
5. **Keyboard-first, place-preserving.** Interactions never lose focus, scroll or history.
6. **One source of truth.** The single HTML file is the product; tests import its exact module, with no control characters and no divergence between browser and Node.

### 2.2 Data model
* **Node key:** `Type/uuid`; if uuid is absent: `Type/~name:<tenant>:<name>`.
* **Indexes:**
  * `byKey`
  * `byUuidVariant → key[]`
  * `byQualifiedName (type, tenant, cloud, name) → key[]`
  * `byTenantName (type, tenant, name) → key[]`
  * `byName (type, name) → key[]`
  * `byType → key[]`
* **Ref grammar:** the five forms in Loop 1. Parse once, in `refs`.
* **Resolution:** uuid (type-filtered, config-preferred) → qualified-name ladder → `ambiguous` | `dangling`. Each edge records `resolvedBy`.
* **Taxonomy:** `config | runtime | operational | debug | system`, from patterns plus overrides. Built-in flag from name rules.
* **Redaction:** a key-pattern registry applied to display, snippets and indexing.

### 2.3 Findings contract
`{ruleId, severity: critical|warning|info, confidence: high|medium, subject, rationale, evidenceEdges[]}`. Counts are exact, with at most 500 exemplars per rule. Rules declare their scope (classes) and their built-in policy. Dangling severity comes from the edge's source and target classes.

### 2.4 Information architecture and interaction
* Tabs: Inventory · Explorer · Search · Relationships · Hygiene. A load-report chip in the header shows skipped, ambiguous and dangling counts.
* Explorer: three panes (types | table | inspector), a filter chip per type, natural sort, cached order, and roving-tabindex rows.
* The inspector tabs and the router grammar are as specified in Loop 3. Every hop pushes history.
* Relationships: any root, Dependencies/Impact toggle, edge-class filter, and an accessible list mirror.

### 2.5 Visual system
Keep the current tokens (light and dark, AA contrast). Add state tokens: `--ambiguous` (amber outline) next to `--err` (dangling) and `--ok` (resolved). Add a `built-in` badge (muted) and a `class` badge (Config/Runtime/…). Use monospace for every uuid, ref and JSON value. Truncated text shows in full on hover and focus.

### 2.6 Performance budgets
See the Loop 4 table. The budgets are part of the release gate.

### 2.7 Security and privacy rules
* Keep the CSP exactly as it is (`default-src 'none'`).
* User data reaches the DOM only through text nodes or `setAttribute`, and `innerHTML` sites are allowlisted by test.
* Redaction is on by default.
* No persistence; `no-referrer`.
* Diagnostics exports contain counts only.

### 2.8 Testing strategy (pyramid)

| Layer | Runs | Tooling | Purpose |
|---|---|---|---|
| Unit | every save | `node --test` | grammar, resolver, rules, tokenizer, redaction |
| Property | every push | seeded generator | resolver never picks the wrong object |
| Golden | every push | sanitized real exports | product truth on real data; dangling canary |
| DOM self-test | every push | headless Chrome `#selftest` | focus, scroll, keyboard, history |
| Perf | push (report), release (gate) | `node --test` + `#perf` | budgets |
| Manual | release | checklist | VoiceOver, zoom, contrast, real-export smoke |

### 2.9 Definition of done (per change)
Tests at the right layer · golden manifest diff reviewed · self-test PASS · budgets within +20% · CLAUDE.md and README updated if an invariant changed · no new `innerHTML` site.

---

## 3. Implementation plan

Line numbers refer to `avi-analyzer.html` at `7906b67`. Estimates assume one engineer familiar with the file.

### P0 — Data correctness (blocking) · ~3 days
| # | Task | Where | Acceptance |
|---|---|---|---|
| P0.1 | Make the type segment of `API_PATH` stand alone: `/\/api\/([a-z0-9_]+)(?:\/([^/?#]+))?/i`, and set uuid only when segment 2 exists | `parseRef` 277–290 | Ref-grammar table green |
| P0.2 | Composite node keys; multi-valued `byUuid`; `raws` keyed by node key; migrate call sites (`openObject`, `relState.root`, hygiene subjects, search `uuids`, explorer `openUuid`) | `RefGraph` 574–733, `Dataset` 811–928, UI | Real export: `graph.size === 1,327`; VirtualService and ServiceEngine listed; each row's JSON is its own type |
| P0.3 | Qualified resolution ladder + `ambiguous` edge state + UI badge | `resolve` 634–656, `addObject` 610–613, `detailPanel` 1566 | Real export: 0 wrong-cloud resolutions; dangling ≤ 58, each explained |
| P0.4 | Ingest accounting + runtime self-check banner + load-report chip | `ingestBlob` 913, `renderShell` 1308 | Skipped (187), shared-uuid and ambiguous counts visible; banner fires on an injected violation |
| P0.5 | Replace the NUL `SEP` with the `/` key scheme; add a no-control-chars test | 570 | Browser and Node parity test green |
| P0.6 | `tools/gen-export.mjs` + regression tests L1-1..L1-7 + seeded property test | `tools/` | All green; property test runs 10k generated refs in < 2 s |

**Do these in this order:** P0.1 and P0.3 must ship together. P0.1 alone causes 703 wrong-cloud edges.

### P1 — Trustworthy findings · ~3–4 days
| # | Task | Acceptance |
|---|---|---|
| P1.1 | Taxonomy classifier + override map + sidebar grouping | Real export: the 26 runtime/debug/event types grouped; `BotMapping` = config |
| P1.2 | Built-in detection + rule scoping + class-aware dangling severity | Healthy export: 0 critical, 0 findings on built-ins |
| P1.3 | Findings contract v2 (confidence, rationale, evidence edges) | Hygiene table shows the rationale; mutation tests green |
| P1.4 | Redaction registry (display, snippets, index) + per-field reveal | Redaction tests green; known secrets absent from the index vocabulary |
| P1.5 | Unicode tokenizer, long-token sub-parts, length-safe snippets | Unicode and long-uuid tests green |
| P1.6 | UTC timestamp normalization; prototype-safe lookups; scanner degrade-not-throw; escaped-key fix | TZ matrix and robustness tests green |

### P2 — Interaction and accessibility · ~5 days
| # | Task | Acceptance |
|---|---|---|
| P2.1 | Store + render regions; table shell rendered once, `<tbody>` swaps | Self-test: focus and scroll retained |
| P2.2 | Natural sort + memoized `orderIndex` + de-duplicated column builds | `vs-2 < vs-10`; cached sort ≤ 5 ms; race test green |
| P2.3 | Keyboard model (listbox sidebar, roving rows, header buttons, shortcut sheet) | Self-test reachability green; VoiceOver pass |
| P2.4 | Hash router + history + `beforeunload` + window drop overlay + replace-confirm | Back/Forward restore state; dataset survives |
| P2.5 | Three-pane Explorer + inspector tabs (Overview / References / JSON / Impact) | Usability targets met |
| P2.6 | Relationships: any root, Dependencies/Impact, edge-class filter, list mirror | "What breaks if I delete pool X" in ≤ 3 interactions |
| P2.7 | Per-type filter chip; sort reset on type change | L3-5 and L3-8 regressions green |

### P3 — Scale and quality gates · ~3 days
| # | Task | Acceptance |
|---|---|---|
| P3.1 | Idle-time index build + "Search ready" status | First search after load ≤ 100 ms |
| P3.2 | Index diet (typed postings, skip redacted/base64) | Heap delta ≤ 2.5× file at 100 MB |
| P3.3 | `#perf` and `#selftest` routes | Both render PASS in headless Chrome |
| P3.4 | Sanitizer + golden corpus + manifests + dangling canary | Sanitizer leak test green; golden suite green |
| P3.5 | GitHub Actions (Node 20/22, headless self-test, perf report) | Green on push |
| P3.6 | Docs: CLAUDE.md invariants, README limits, CHANGELOG, version stamp, release checklist | Reviewed |

**Total:** ~14–15 engineer-days. P0 alone fixes every S0 and is shippable on its own.

### Risks and open questions
* **Tenant-sharing semantics** (the admin-tenant rung of the ladder) is an ASSUMPTION. A multi-tenant sanitized export is needed to validate it.
* **The taxonomy will drift** across controller versions. The override map and the `unclassified` bucket keep that safe, and the golden corpus catches regressions.
* **Redaction may hide a field someone needs.** Mitigated by per-field reveal and a visible "N fields masked" note.
* **The P0.2 key migration touches many call sites.** Land it behind the invariant self-check and golden test so a missed site fails loudly.
* **Open:** which browsers must be supported (Safari affects the date and timezone work)? What is the largest export size you need to support? Can you supply exports from older controller lines for the golden corpus?

### What to keep exactly as is
The `ConfigScanner`/`scanBlob` streaming design, raw-slice storage, the exact-count + capped-exemplars contract, the strict CSP, `el()` text-node construction, the light/dark tokens, and the test-extraction harness. These are the reasons the fixes above stay small.

---

## 4. Implementation status (v2.0.0, 2026-12-06)

P0 through P3 are implemented in `avi-analyzer.html` v2.0.0. The verification
evidence is below. **[M]** means measured, **[T]** means covered by an automated
test.

| Phase | Status | Evidence |
|---|---|---|
| P0.1–P0.3 | Done | Real 30.2.5 export: 1,327 objects, 81 types, VirtualService (15/15 refs resolved) and ServiceEngine present. 5,781 edges: 2,841 resolved by uuid, 2,882 by name. 0 dangling from config objects, 0 ambiguous. All 58 dangling refs are from `Alert.obj_ref`/`related_refs`. **[M]** Property test: >10k generated refs across 3 seeds, each resolved to its intended target or `ambiguous`. **[T]** |
| P0.4 | Done | Load report (seen 1,514 · indexed 1,327 · skipped 187 by type) and self-check banner. `selfCheck()` returns `[]` on real, golden and generated data. **[T]** |
| P0.5 | Done, with a variation | Node keys use `/` as planned. Internal composite map keys use the printable `U+241F` separator instead of NUL. The static test asserts there are no control characters. **[T]** |
| P0.6 | Done | `tools/gen-export.mjs`, `resolver.test.mjs` (L1-1…L1-7) |
| P1.1–P1.6 | Done | `hygiene.test.mjs` (rule table, 11 mutation tests, healthy export has 0 findings), `redaction.test.mjs`, `unicode-search.test.mjs`, `robustness.test.mjs` (TZ matrix across 5 zones in child processes) **[T]** |
| P2.1–P2.7 | Done | `#/selftest` drives the real router: filter focus is retained, Explorer, inspector masking, Search, Hygiene and Graph. **[T]** Browser pass at 800 px and 1400 px. **[M]** |
| P3.1–P3.3 | Done | Headless Chrome, 50k generated objects (18 MB): ingest 0.8 s, index 1.0 s (idle), warm search ≤ 7 ms, cached sort ≈ 0 ms, impact query 0.1 ms. **[M]** |
| P3.4 | Done | `tools/sanitize-export.mjs` with its own leak test. The golden manifest reproduces the real export's numbers exactly. An independent spot check found 0 real IPs, emails, hostnames or user names verbatim in the golden file. The only verbatim strings are 8 generic product or schema terms. **[M]** |
| P3.5 | Done, not yet run on GitHub | `.github/workflows/ci.yml`. The workflow runs once it is pushed. |
| P3.6 | Done | CLAUDE.md, README, CHANGELOG, `docs/RELEASE_CHECKLIST.md`, version stamp 2.0.0 |

**Not yet verified (manual):**
* VoiceOver/NVDA pass and the usability targets from Loop 3.
* Firefox and Safari. Only Chrome was exercised.
* Heap ≤ 2.5× file at 100 MB (P3.2). The `#/perf` heap figure (254 MB at 18 MB)
  includes the generator's in-memory object tree and JSON string, so it is not
  a clean measurement of the analyzer alone.
* The admin-tenant rung and the taxonomy override map remain ASSUMPTIONS until
  a multi-tenant export joins the golden corpus.

**Found during implementation:**
* `isBlob` treated any text over 512 characters made only of letters, digits
  and spaces as base64, which dropped long prose from search. It now allows
  only base64 characters and line breaks. **[T]**
* Resolver behavior: a ref with an explicit `tenant=` that has no matching
  object in that tenant still falls back to the admin tenant. This is
  consistent with Avi's shared admin objects, and it is pinned in
  `resolver.test.mjs`.
