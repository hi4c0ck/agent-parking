# Release checklist

Use this checklist for a versioned Agent Parking release.

## Before tagging

- [ ] Confirm the target Hermes minimum version and SDK API compatibility.
- [ ] Update `package.json`.
- [ ] Update `package-lock.json` top-level `version` and `packages[""].version`.
- [ ] Update `plugin.yaml`.
- [ ] Update `dashboard/manifest.json`.
- [ ] Run `npm run version:check`.
- [ ] Run `npm run test:unit`.
- [ ] Run the Python pytest suite.
- [ ] Run `npm run build` and commit the generated `desktop/plugin.js`.
- [ ] Confirm `git diff --exit-code -- desktop/plugin.js` after the build.
- [ ] Run `tools/deploy.sh --dry-run` against an isolated Hermes home.
- [ ] Run an isolated deployment and `tools/deploy.sh --check`.
- [ ] Verify `plugins.enabled` is updated exactly once and the deployed Desktop directory has no `.hermes-package.json`.
- [ ] Run or inspect CI on Linux, Windows and macOS according to the actual workflow matrix.
- [ ] Refresh screenshots/GIF/video when UI behavior has materially changed.
- [ ] Review README, installation, environment, architecture, operations and security documentation.

## After release

- [ ] Create/publish the release notes.
- [ ] Verify the repository tag and release version agree with all manifests.
- [ ] Update the Hermes plugin catalogue entry if required.
- [ ] Perform a smoke install on a clean Hermes root and on an existing installation.
- [ ] Confirm upgrade and reload behavior in Hermes Desktop.
