# Plugin update manager

Checks the third-party plugins in the current dsh profile, updates the selected registry-installed ones in one pass with summarized release notes, and can export or import plugins with their configuration.

**Compatible with: dsh 0.2.3 / 0.3.0-rc.2**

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
- Tick single rows, select all, then use **Update selected** or **Update all**.
- When a newer version exists, an OpenAI-compatible model API fetches and summarizes its release notes and shows the summary under that plugin.
- Each row reports its outcome, whether dsh needs a restart, and why a failure happened.
- Tick any installed third-party plugin (only ticked rows are exported) and use **Export selected** to download a `.tar.gz` with the plugin files and its current profile row configuration.
- Use **Import plugins** on such an archive: it previews the plugins, installs missing ones, and restores their row configuration. Installed plugins are skipped.

## Compatibility

- `Compatible with: dsh 0.2.3 / 0.3.0-rc.2`
- `package.json` declares `engines.dsh: ^0.2.3-alpha.3 || ^0.3.0-rc.1`; a host outside that range refuses to install or start this bundle.
- Loaded on dsh 0.2.3-alpha.4, dsh 0.3.0-rc.1, and dsh 0.3.0-rc.2 Web profiles; the Plugins tab entry registers. Export/import archive handling, the Host routes, and the client import flow are covered by automated round-trip tests; a full browser download/upload run against 0.3.0-rc.x has not been exercised.
- dsh 0.3.0-rc.2 shares the 0.3.0-rc.1 plugin surfaces: its upgrade guide adds only Computer Use changes, and the `pluginManager` Remote declarations are unchanged.
- dsh 0.3.0-alpha.x and 0.3.0-beta.x are outside this range; upgrade to 0.3.0-rc.2 or a newer 0.3.x release to install this bundle.
- It contributes a `plugins.tab` entry through the `pluginManager` Remote, so it needs a Web composition such as `@deepseek-ai/dsh-web-app`.

## Release summaries

Summaries are optional and configured inside the tab:

- Endpoint, model, and API key of any HTTPS OpenAI-compatible API; loopback and private addresses are rejected.
- Without a custom key, the environment's `DEEPSEEK_API_KEY` is used for `https://api.deepseek.com` only.
- **Test** verifies the settings before you rely on them, and a custom key can be cleared at any time.

The key never leaves the Host: only a masked preview and its source are shown.

## Export and import

- **Export selected** packs the checked plugins' installed package files, the written profile/home configuration override (`configEditor` override) on the rows each bundle declares, and whether each bundle is enabled. The archive is a gzip-compressed tar with `manifest.json` (`format: "dsh-plugin-bundle"`, `formatVersion: 1`) and `plugins/<index>/` package files. A source spec outside the two reproducible forms below (for example a local path) is omitted from the manifest, so no local path is recorded.
- **Import plugins** validates the archive, unpacks each package under the profile's `.dsh-plugin-imports/`, and shows a preview before installing anything. A source spec is tried only when it is the plugin's own registry spec at that exact version or a Git spec pinned to a full 40-character commit; any other source (local path, tarball URL, moving tag, alias) is ignored and the package files from the archive are installed instead. A fallback install is a local source and is not auto-updatable.
- After a source install, a cancelled preview, or closing the panel, the Host removes unpacked import directories that no profile `file:`/`link:` dependency references; referenced directories stay. If a profile dependency uses a form the Host cannot classify (for example `workspace:`), cleanup is skipped and the directories stay. An interrupted import can leave its unpacked directories behind.
- Already installed plugins are skipped; an import never replaces or updates them. The running update-manager bundle itself is never exported or imported.
- Configuration is applied through DSH's config editor, only to rows the installed bundle declares; missing rows and per-row validation failures are reported in the panel. If an install needs a restart before its rows are live, the rows it could not restore are reported as not restored. A plugin exported while disabled is installed, configured, then disabled again; it is briefly enabled while its configuration is written, and a failure to disable it, a higher-layer override, or a disable that only takes effect after restart is reported.
- Closing the result panel gives up per-entry retry for failed installations and cleans their unused unpacked directories; re-import the archive to retry.
- The credential store is never included. Row configuration is exported as-is, and package files are copied from the installed package directory (skipping `node_modules`, `.git`, and symlinks), so `.env`, `*.pem`, `*.key`, or similar files inside a package are included. A plugin that stores a secret directly in its row config carries that value too; review an archive before sharing it.
- An import in progress cannot be cancelled; if the page reconnects, the import panel is cleared and the install may be partially complete. Re-importing the archive skips plugins that are already installed.
- Limits: up to 100 plugins and 128 MiB of package files (128 MiB per package) per export; uploads are capped at 160 MiB compressed and 384 MiB unpacked. The reader accepts only regular files and directories and rejects absolute paths, `..`, links, duplicate paths, `node_modules`, and packages whose files disagree with `manifest.json`.
- pnpm build scripts are never approved automatically; a blocked install offers the same explicit allow-and-retry action as an update.

## Security and privacy

- No secret is stored in this repository. The summarizer key lives in the Host credential store and is never returned to the page, only a masked preview and its source.
- The custom endpoint must be `https:` and must not point at a loopback or private address. A plain `http:` endpoint is rejected because the bearer key would cross the wire in clear text.
- Release-note text fetched from npm and GitHub is sent only to the endpoint you configure.
- The Host writes only non-secret settings (`enabled`, `baseUrl`, `model`, `apiKeyRef`) to `dsh-update-manager.json` in the profile directory. An import also unpacks package directories under `<profile>/.dsh-plugin-imports/`, which stay in place when a fallback install references them.
- Export, import, configuration-restore, and cleanup routes are owner-only. The archive reader is bounded and rejects links and path traversal; installs go through dsh's plugin manager with the manifest name and version as the expected package, and configuration edits are limited to the installed bundle's declared rows. Cleanup removes only `pkg-*` directories under the profile's `.dsh-plugin-imports/` that no `file:`/`link:` dependency references.
- Every route is owner-only, responses are `no-store`, and requests are bounded (15 s registry/GitHub fetches, 60 s model calls, size caps).

## Scope and limits

- The list covers third-party plugins installed in the profile. Only registry installs can be updated here; plugins from Git, a local directory, or an archive are listed but marked as not auto-updatable and can still be exported. Bundles shipped with dsh are hidden.
- The plugin never updates or imports itself.
- When pnpm refuses to run a package's build script, allow it in the profile as pnpm suggests, then retry.

## Development

```sh
npm run check   # syntax + undeclared-identifier check + Host unit tests
npm test
```

## Documentation

- [docs/DETAIL.md](docs/DETAIL.md) - English detail page
- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) - Chinese detail page

## License

MIT
