# Applying this documentation pack

> **Historical preparation note.** This file records an earlier documentation overlay prepared against the commit and version below; it is not the current release manifest or deployment guide. Use `README.md`, `plugin.yaml` and the current `docs/` pages for active project state.

Prepared against `hi4c0ck/agent-parking`, branch `fix/runtime-cleanup`, HEAD `99bc2b2a13e789534542ce494562a591bdaa03be`, project version `0.2.2`.

This is an overlay pack, not a full source checkout. Extract its contents into the repository root and review the replacements before committing.

## Replacements

- `README.md` — consolidated project, feature, install, permissions, development and troubleshooting guide.
- `hermes-plugin-catalogue.md` — corrected v2 fleet-policy and installation description.
- `dashboard/manifest.json` — description aligned with the actual read-only `/status` route and local JSONL audit file.
- `.github/workflows/ci.yml` — proposed macOS test/build/Python/deploy lanes in addition to the existing platform coverage.

## New files

- `CONTRIBUTING.md`
- `docs/INSTALLATION.md`
- `docs/ENVIRONMENT.md`
- `docs/DEVELOPMENT.md`
- `docs/ARCHITECTURE.md`
- `docs/OPERATIONS.md`
- `docs/SECURITY.md`
- `docs/RELEASE-CHECKLIST.md`
- `.editorconfig`
- `.gitattributes`
- `.nvmrc`
- `.python-version`
- `requirements-deploy.txt`
- `requirements-dev.txt`

## Review points before commit

1. Review the proposed macOS CI lanes on their first run. They are added to the workflow file but have not been executed as part of preparing this pack.
2. The workflow currently does not exercise Windows Git Bash deployment; the documentation calls that out rather than claiming coverage.
3. The deployment script does not read `.env` files. The environment guide documents the actual `HERMES_HOME`, `HERMES_PYTHON` and legacy `HERMES_PY` inputs instead.
4. Check the latest Hermes minimum version and SDK contract before publishing a release; the docs reflect the current repository manifests (`0.2.2`, Hermes `>=1.1.2`).
5. The existing `docs/plugin.md` and `docs/media/` are retained in the repository and are linked from the new README; they are not duplicated in this overlay.

No GitHub branches, files, commits, releases or settings were modified while preparing this pack.
