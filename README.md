# Plugin update manager

Checks the third-party plugins in the current dsh profile, updates the registry-installed ones, shows their release notes directly, and can export or import plugins with their configuration.

**Compatible with: dsh 0.2.3 / 0.3.0-rc.4**

[中文说明](README.zh.md)

## Install

Replace `web` with the profile you run:

```sh
dsh plugin --profile web add github:suiy-2021/dsh-plugin-update-manager
```

From a local checkout:

```sh
dsh plugin --profile web add /path/to/dsh-plugin-update-manager
```

After the install, **Plugin updates** appears as a tab on the **Plugins** page.

## What it does

- Lists every third-party plugin installed from an npm registry in the current profile and checks each for a newer release.
- Tick single rows or select all, then use **Update selected** or **Update all**.
- When a newer version exists, fetches the release notes directly (GitHub Releases, then the npm README changelog) and shows the raw text under that plugin. There is no AI summary, model call, API key, or settings panel.
- Each row reports its outcome, whether dsh needs a restart, and why a failure happened; a failed release-notes fetch can be retried inline.
- Tick any installed third-party plugin and use **Export selected** to download a `.tar.gz` with the plugin files, profile row configuration overrides, and enabled state.
- Use **Import plugins** on such an archive: it previews the plugins, installs missing ones, and restores their row configuration. Installed plugins are skipped.

## Compatibility

- `package.json` declares `engines.dsh: ^0.2.3-alpha.3 || ^0.3.0-rc.1 || ^0.4.0-alpha.1`; a host outside that range refuses to install or start this bundle.
- Loaded on dsh 0.2.3-alpha.4 and dsh 0.3.0-rc.1/rc.2/rc.4 Web profiles. dsh 0.4.0-alpha.1's upgrade guide and the plugin's DSH surfaces were reviewed and need no code change, but a full run on 0.4.0-alpha.1 has not been exercised. The range admits the 0.4.0 prerelease line from 0.4.0-alpha.1 (alpha.2, beta, rc) and 0.4.x; 0.4.0-alpha.0 and 0.5.x are outside it.
- dsh 0.3.0-alpha.x and 0.3.0-beta.x are outside this range.
- It contributes a `plugins.tab` entry through the `pluginManager` Remote, so it needs a Web composition such as `@deepseek-ai/dsh-web-app`.

## Release notes

- Source order: GitHub Releases bodies for `from < version <= to`, then the README changelog section (`Changelog` / `更新日志` / `更新说明`), capped at 12000 characters.
- No AI summarization, no model or external AI service, and no API key or settings; the tab has no summary settings panel.
- A failed fetch shows its reason inline with a retry action; a version with no notes shows a short message. The Host caches one range's notes for 5 minutes (up to 50 entries).

## Export and import

- **Export selected** writes a gzip tar: `manifest.json` (`format: "dsh-plugin-bundle"`, `formatVersion: 1`), `plugins/<index>/` package files, the profile/home row configuration override on rows the bundle declares, and `enabled`. Sources are recorded only in reproducible forms (the plugin's own registry spec at the exact version, or a Git spec pinned to a full 40-character commit); anything else is omitted.
- **Import plugins** validates the archive, unpacks each package under `<profile>/.dsh-plugin-imports/`, and previews before installing. Only reproducible sources are installed directly; any other source uses the bundled package files (a local fallback, not auto-updated). Already installed plugins are skipped, and the update manager itself is never exported or imported.
- Row configuration is restored through DSH's config editor, only for rows the installed bundle declares. A plugin exported while disabled is installed, configured, then disabled again (it is briefly enabled while its configuration is written); rows that need a restart before they are live are reported as not restored.
- The credential store is not included. Package files are copied as-is (skipping `node_modules`, `.git`, and symlinks), so `.env`, `*.pem`, `*.key`, or plaintext values in row configuration can travel in the archive; review an archive before sharing it.
- Limits: export up to 100 plugins and 128 MiB (128 MiB per package) / 60000 files; upload 160 MiB compressed, 384 MiB unpacked, 200 config rows per plugin. The reader rejects links, absolute paths, `..`, duplicate paths, `node_modules`, and packages whose files disagree with `manifest.json`.
- Cleanup removes unused `pkg-*` directories under `.dsh-plugin-imports/` that no `file:`/`link:` dependency references; unclassifiable dependency forms fail closed; an interrupted import can leave directories behind.
- pnpm build scripts are never approved automatically; a blocked install offers the same explicit allow-and-retry action as an update.

## Security and privacy

- No secret is stored in this repository, and the plugin calls no model or external AI service; release notes are fetched only from `registry.npmjs.org` and GitHub.
- The Host no longer reads or writes `dsh-update-manager.json` (an old file can be deleted); imports unpack package directories under `<profile>/.dsh-plugin-imports/`.
- Every route is owner-only with `no-store` responses and bounded fetches (15 s, size caps); installs go through the DSH plugin manager with the manifest name and version as the expected package, and configuration edits are limited to the installed bundle's declared rows.

## Scope and limits

- Only registry installs can be updated here; plugins from Git, a local directory, or an archive are listed but marked as not auto-updatable and can still be exported. Bundles shipped with dsh are hidden.
- The plugin never updates or imports itself.
- When pnpm refuses to run a package's build script, allow it in the profile as pnpm suggests, then retry.

## Development

```sh
npm run check   # syntax + undeclared-identifier check + Host/Client unit tests
npm test
```

## Documentation

- [docs/DETAIL.md](docs/DETAIL.md) - English detail page
- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) - Chinese detail page

## License

MIT
