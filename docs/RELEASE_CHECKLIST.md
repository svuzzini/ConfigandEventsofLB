# Release checklist

1. **Version:** bump `APP_VERSION` in `avi-analyzer.html` and `version` in
   `package.json` to the same value (`static.test.mjs` checks this). Add a
   `CHANGELOG.md` entry.
2. **Tests:** run `npm test`. All suites must pass, including golden and static.
3. **Golden manifests:** run `node tools/golden-manifest.mjs --check`. If a
   manifest changed on purpose, run `npm run golden` and review every changed
   number in the diff. A changed resolver count needs an explanation in the
   commit message.
4. **Self-test:** `npm run selftest` must print `SELFTEST PASS`.
5. **Performance:** run `npm run perf` and compare with the previous release.
   Investigate any metric that is more than 20% slower.
6. **Real exports, where available:** for each controller line you support, run
   `node tools/run-browser.mjs --load <export.json>`. Check that `selfCheck` is
   `[]`, the object count matches the controller, and the dangling refs from
   configuration objects are explained.
7. **Manual pass in Chrome, Firefox and Safari (`file://`):**
   1. Load an export by dropping it on the page and by using the picker.
   2. Check the Explorer: keyboard navigation, inspector tabs, and reveal/mask
      on an object with secrets.
   3. Check Search: a Unicode name and a long uuid.
   4. Open the Graph, then switch to impact.
   5. Check Hygiene: change the scope and copy as CSV.
   6. Check that Back and Forward work.
   7. Confirm that dropping a second file asks before replacing.
   8. Repeat in dark mode.
8. **Privacy:** confirm nothing under `examples/` is unsanitized. Sanitized
   golden files come from `tools/sanitize-export.mjs` with a random key.
9. **Tag:** tag the commit `vX.Y.Z`. The release artifact is the single file
   `avi-analyzer.html`.
