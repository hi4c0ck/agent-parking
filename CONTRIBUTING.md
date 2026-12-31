# Contributing

Thanks for helping improve Agent Parking. The project is a Hermes Desktop pane plus a local Python plugin and status API.

## Before submitting a change

1. Read [Development and testing](docs/DEVELOPMENT.md), [Architecture](docs/ARCHITECTURE.md) and [Security and privacy](docs/SECURITY.md).
2. Keep the Desktop authoring source in `src/desktop/plugin.js`; do not hand-edit `desktop/plugin.js`.
3. Preserve the separation between Desktop UI, Agent SDK lifecycle RPCs and the read-only dashboard status API.
4. Keep lifecycle results grounded in verified Hermes state. Do not animate an operation as successful merely because the user clicked.
5. Do not add a dependency, network call, data store or environment variable without documenting why it is necessary.

## Local checks

```bash
npm ci
npm run test:unit
npm run version:check
npm run build
python -m pip install -r requirements-dev.txt
python -m pytest --rootdir=tests --import-mode=importlib -q tests
sh tools/deploy.sh --help
```

After building, verify the generated artifact is clean and committed:

```bash
git diff --exit-code -- desktop/plugin.js
```

If deployment or configuration behavior changed, run `tools/deploy.sh --dry-run`, perform an isolated deployment into a temporary Hermes home, and finish with `tools/deploy.sh --check`.

## Version changes

Keep these files in sync:

- `package.json`
- `package-lock.json` root version and `packages[""].version`
- `plugin.yaml`
- `dashboard/manifest.json`

Run `npm run version:check` before opening a release PR.

## Pull requests

A useful PR includes:

- a short problem statement and user-visible impact;
- the design/behavior change and any compatibility assumptions;
- tests run and operating systems actually tested;
- screenshots or recordings for visible UI changes;
- notes about migration, deployment or permission changes;
- updated documentation where behavior or configuration changed.

Do not label a platform as tested unless the relevant tests were actually run there. The proposed CI workflow adds macOS lanes, but the first macOS run should be inspected before treating that coverage as established.
