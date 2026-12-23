/**
 * Unit tests for the Host half's pure helpers. Run with `npm test` or `node --test scripts/test-host.mjs`.
 *
 * Importing index.js only defines the plugin (its `apply` is invoked by the Loader), so the exported helpers can be
 * tested without a running Host.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { lstat, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  answerExport, answerImport, answerImportCleanup, answerImportConfig, answerNotes,
  changelogSection, compareVersions, githubRepo, isPackageName, isVersion, readJsonBody, versionOfTag,
} from '../index.js'
import {
  ARCHIVE_FORMAT, ARCHIVE_VERSION, exportableInstallSource, isJsonValue, parseImportArchive, parseTar, rowsForBundle,
  tarEndMarker, tarEntryChunks, tarEntryPadding, validateArchiveManifest,
} from '../archive.js'

test('compareVersions orders releases and prereleases', () => {
  assert.ok(compareVersions('0.4.8', '0.4.9') < 0)
  assert.ok(compareVersions('0.4.9', '0.4.8') > 0)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.ok(compareVersions('1.0.0-rc.1', '1.0.0') < 0)
  assert.ok(compareVersions('1.0.0-beta.2', '1.0.0-beta.10') < 0)
  assert.ok(compareVersions('1.2', '1.10') < 0)
  assert.equal(compareVersions('1.0.0+build.1', '1.0.0+build.2'), 0)
})

test('githubRepo accepts the common manifest forms', () => {
  assert.equal(githubRepo('git+https://github.com/PC2005-cloud/dsh-pet.git'), 'PC2005-cloud/dsh-pet')
  assert.equal(githubRepo({ url: 'https://github.com/o/n' }), 'o/n')
  assert.equal(githubRepo('github:o/n'), 'o/n')
  assert.equal(githubRepo('github:o/n#main'), 'o/n')
  assert.equal(githubRepo('git@github.com:o/n.git'), 'o/n')
  assert.equal(githubRepo('git+ssh://git@github.com/o/n.git'), 'o/n')
  assert.equal(githubRepo('https://gitlab.com/o/n'), undefined)
})

test('versionOfTag keeps only the version', () => {
  assert.equal(versionOfTag('v0.4.9'), '0.4.9')
  assert.equal(versionOfTag('release-0.4.9'), '0.4.9')
  assert.equal(versionOfTag('v1.2.3-beta.1'), '1.2.3-beta.1')
  assert.equal(versionOfTag('v1.2.3+build.1'), '1.2.3+build.1')
  assert.equal(versionOfTag('nightly'), undefined)
})

test('changelogSection extracts a named section, with or without a colon', () => {
  const readme = '# Title\n\n## Changelog\n\n- one\n\n## License\nMIT'
  assert.equal(changelogSection(readme), '## Changelog\n\n- one\n\n')
  assert.equal(changelogSection('## Changelog:\n- two'), '## Changelog:\n- two')
  assert.equal(changelogSection('### 更新日志\n- 中文'), '### 更新日志\n- 中文')
  assert.equal(changelogSection('no section here'), '')
})

test('readJsonBody handles empty, invalid, oversized, and valid bodies', async () => {
  const empty = await readJsonBody(new Request('http://x/', { method: 'POST' }))
  assert.equal(empty.body, undefined)
  assert.equal(empty.error, undefined)

  const invalid = await readJsonBody(new Request('http://x/', { method: 'POST', body: 'not json' }))
  assert.equal(invalid.error.status, 400)

  const oversized = await readJsonBody(new Request('http://x/', { method: 'POST', body: 'x'.repeat(70000) }))
  assert.equal(oversized.error.status, 413)

  const valid = await readJsonBody(new Request('http://x/', { method: 'POST', body: JSON.stringify({ name: 'dsh-pet' }) }))
  assert.equal(valid.error, undefined)
  assert.equal(valid.body.name, 'dsh-pet')
})

test('answerNotes returns the fetched release notes verbatim', async () => {
  const originalFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (url) => {
    requested.push(String(url))
    if (String(url).startsWith('https://registry.npmjs.org/')) {
      return new Response(JSON.stringify({
        name: 'demo-plugin',
        repository: { type: 'git', url: 'https://github.com/o/r.git' },
        readme: '# Demo\n\n## Changelog\n- readme fallback\n',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify([
      { tag_name: 'v2.0.0', body: '## Changes\n- second' },
      { tag_name: 'v1.5.0', body: '- first' },
      { tag_name: 'v1.0.0', body: '- old' },
    ]), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const response = await answerNotes(new Request('http://x/', {
      method: 'POST', body: JSON.stringify({ name: 'demo-plugin', from: '1.0.0', to: '2.0.0' }),
    }))
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.source, 'github-release')
    assert.match(payload.text, /## 1\.5\.0/u)
    assert.match(payload.text, /## 2\.0\.0/u)
    assert.doesNotMatch(payload.text, /## 1\.0\.0/u)
    assert.ok(payload.notesChars > 0)
    assert.ok(requested.some(url => url.includes('/releases?per_page=30')))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('answerNotes rejects missing parameters and reports no notes', async () => {
  const bad = await answerNotes(new Request('http://x/', {
    method: 'POST', body: JSON.stringify({ name: 'demo-plugin' }),
  }))
  assert.equal(bad.status, 400)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://registry.npmjs.org/')) {
      return new Response(JSON.stringify({
        name: 'empty-plugin',
        repository: { url: 'https://github.com/o/none' },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const response = await answerNotes(new Request('http://x/', {
      method: 'POST', body: JSON.stringify({ name: 'empty-plugin', from: '1.0.0', to: '2.0.0' }),
    }))
    const payload = await response.json()
    assert.equal(payload.ok, false)
    assert.equal(payload.code, 'no-notes')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('isPackageName and isVersion validate request parameters', () => {
  assert.equal(isPackageName('dsh-pet'), true)
  assert.equal(isPackageName('@scope/name'), true)
  assert.equal(isPackageName('Upper'), false)
  assert.equal(isPackageName('bad name'), false)
  assert.equal(isVersion('0.4.9'), true)
  assert.equal(isVersion('0.4.9-rc.1'), true)
  assert.equal(isVersion('0.4.9+build.1'), true)
  assert.equal(isVersion('0.4'), false)
})

test('answerNotes falls back to the README changelog when no release is usable', async () => {
  const originalFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (url) => {
    requested.push(String(url))
    return new Response(JSON.stringify({
      name: 'readme-only-plugin',
      readme: '# Demo\n\n## Changelog\n- readme only\n\n## License\nMIT',
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const response = await answerNotes(new Request('http://x/', {
      method: 'POST', body: JSON.stringify({ name: 'readme-only-plugin', from: '1.0.0', to: '2.0.0' }),
    }))
    const payload = await response.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.source, 'readme-changelog')
    assert.match(payload.text, /- readme only/u)
    assert.doesNotMatch(payload.text, /## License/u)
    assert.equal(requested.some(url => url.includes('api.github.com')), false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('answerNotes caches repeated range requests', async () => {
  const originalFetch = globalThis.fetch
  let releaseCalls = 0
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://registry.npmjs.org/')) {
      return new Response(JSON.stringify({
        name: 'cached-plugin',
        repository: { type: 'git', url: 'https://github.com/o/cached.git' },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    releaseCalls += 1
    return new Response(JSON.stringify([{ tag_name: 'v2.0.0', body: '- cached notes' }]), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    const ask = () => answerNotes(new Request('http://x/', {
      method: 'POST', body: JSON.stringify({ name: 'cached-plugin', from: '1.0.0', to: '2.0.0' }),
    }))
    const first = await (await ask()).json()
    const second = await (await ask()).json()
    assert.deepEqual(second, first)
    assert.equal(first.source, 'github-release')
    assert.equal(releaseCalls, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('answerNotes reports a failed fetch and rejects invalid versions', async () => {
  const bad = await answerNotes(new Request('http://x/', {
    method: 'POST', body: JSON.stringify({ name: 'broken-plugin', from: '1.0', to: '2.0.0' }),
  }))
  assert.equal(bad.status, 400)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('boom', { status: 500, headers: { 'content-type': 'text/plain' } })
  try {
    const response = await answerNotes(new Request('http://x/', {
      method: 'POST', body: JSON.stringify({ name: 'broken-plugin', from: '1.0.0', to: '2.0.0' }),
    }))
    assert.equal(response.status, 502)
    const payload = await response.json()
    assert.equal(payload.ok, false)
    assert.equal(payload.code, 'notes-failed')
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* ----------------------------------------------------------- export/import */

function tarFrom(files) {
  const parts = []
  for (const file of files) {
    parts.push(...tarEntryChunks(file.path, file.data.length, { mode: file.mode ?? 0o644, mtime: file.mtime ?? 0 }))
    parts.push(file.data, tarEntryPadding(file.data.length))
  }
  parts.push(tarEndMarker())
  return Buffer.concat(parts)
}

function archiveOf(manifest, files) {
  return gzipSync(tarFrom([{ path: 'manifest.json', data: Buffer.from(typeof manifest === 'string' ? manifest : JSON.stringify(manifest)) }, ...files]))
}

function packageJsonOf(name, version) {
  return Buffer.from(JSON.stringify({ name, version, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
}

function demoPluginSpec(overrides = {}) {
  return {
    name: 'demo-plugin',
    version: '1.2.3',
    source: 'demo-plugin@1.2.3',
    rows: [{ id: 'demo-row', name: 'demo-plugin', config: { columns: 6 } }],
    ...overrides,
  }
}

function demoManifest(plugins = [demoPluginSpec()]) {
  return { format: ARCHIVE_FORMAT, formatVersion: ARCHIVE_VERSION, createdAt: '2026-01-01T00:00:00.000Z', plugins }
}

function demoFiles() {
  return [
    { path: 'plugins/0/package.json', data: packageJsonOf('demo-plugin', '1.2.3') },
    { path: 'plugins/0/index.js', data: Buffer.from('export function apply() {}\n') },
  ]
}

function fakeContext(directory, bundles, configuration = []) {
  return {
    get(key) {
      if (key === 'profileContext') return { dir: directory }
      if (key === 'pluginManager') return { listBundles: async () => bundles }
      if (key === 'configEditor') {
        return {
          configuration: () => configuration,
          editRow: async () => {},
        }
      }
      return undefined
    },
  }
}

test('tar writer and reader round-trip short and PAX-long paths', () => {
  const longPath = `plugins/0/${'nested/'.repeat(30)}file.txt`
  const tar = tarFrom([
    { path: 'manifest.json', data: Buffer.from('{}'), mode: 0o600 },
    { path: longPath, data: Buffer.from('payload'), mode: 0o755 },
  ])
  const entries = parseTar(tar)
  assert.deepEqual(entries.map(entry => entry.path), ['manifest.json', longPath])
  assert.equal(entries[1].data.toString(), 'payload')
  assert.equal(entries[1].mode & 0o777, 0o755)
  const tampered = Buffer.from(tar)
  tampered[0] ^= 1
  assert.throws(() => parseTar(tampered), /checksum/u)
})

test('validateArchiveManifest checks format, duplicates, and row shape', () => {
  const valid = demoManifest()
  assert.equal(validateArchiveManifest(valid).manifest.plugins.length, 1)
  assert.match(validateArchiveManifest({ ...valid, formatVersion: 2 }).error, /版本/u)
  assert.match(validateArchiveManifest({ ...valid, plugins: [demoPluginSpec(), demoPluginSpec()] }).error, /重复/u)
  const badRow = demoManifest([demoPluginSpec({ rows: [{ id: 'bad id', name: 'demo-plugin', config: {} }] })])
  assert.match(validateArchiveManifest(badRow).error, /配置/u)
  const commit = 'a'.repeat(40)
  for (const source of [
    'demo-plugin@1.2.3',
    `github:o/demo#${commit}`,
    `github:o/demo#${commit}&path:sub/dir`,
    `git+https://example.com/o/demo.git#${commit}`,
    `https://example.com/o/demo#${commit}`,
  ]) {
    assert.equal(validateArchiveManifest(demoManifest([demoPluginSpec({ source })])).manifest.plugins[0].source, source)
  }
  for (const source of [
    'demo-plugin', 'demo-plugin@1.2.4', 'https://example.com/demo-plugin-1.2.3.tgz',
    'https://example.com/demo#${commit}', 'https://user:pass@example.com/o/demo#${commit}',
    `git+ssh://git@example.com/o/demo.git#${commit}`, `github:o/demo#${commit}&path:../evil`,
    `github:o/demo#${commit}&path:a&path:b`, 'github:o/demo#v1.2.3', 'file:/tmp/demo', 'npm:alias',
  ].map(value => value.replaceAll('${commit}', commit))) {
    assert.equal(validateArchiveManifest(demoManifest([demoPluginSpec({ source })])).manifest.plugins[0].source, undefined)
  }
  assert.equal(exportableInstallSource('demo-plugin', '1.2.3', 'demo-plugin@^1.2.0'), 'demo-plugin@1.2.3')
  assert.equal(exportableInstallSource('demo-plugin', '1.2.3', 'demo-plugin@latest'), 'demo-plugin@1.2.3')
  assert.equal(exportableInstallSource('demo-plugin', '1.2.3', 'demo-plugin@1.2.3'), 'demo-plugin@1.2.3')
  assert.equal(exportableInstallSource('demo-plugin', '1.2.3', 'link:/tmp/demo'), undefined)
})

test('parseImportArchive accepts a valid manifest and package files', () => {
  const parsed = parseImportArchive(archiveOf(demoManifest(), demoFiles()))
  assert.equal(parsed.manifest.plugins[0].name, 'demo-plugin')
  assert.deepEqual(parsed.plugins[0].rows, demoPluginSpec().rows)
  assert.match(parsed.plugins[0].files.find(file => file.path === 'index.js').data.toString(), /apply/u)
})

test('parseImportArchive refuses traversal, unknown entries, and mismatched packages', () => {
  const manifest = demoManifest()
  const files = demoFiles()
  assert.throws(() => parseImportArchive(archiveOf(manifest, [...files, { path: 'plugins/0/../evil', data: Buffer.from('x') }])), /不安全的片段/u)
  assert.throws(() => parseImportArchive(archiveOf(manifest, [...files, { path: 'other.txt', data: Buffer.from('x') }])), /未知条目/u)
  assert.throws(() => parseImportArchive(archiveOf(manifest, [files[0], { path: 'plugins/0/node_modules/x.js', data: Buffer.from('x') }, files[1]])), /node_modules/u)
  const otherPackage = { path: 'plugins/0/package.json', data: packageJsonOf('other-plugin', '1.2.3') }
  assert.throws(() => parseImportArchive(archiveOf(manifest, [otherPackage, files[1]])), /不一致/u)
  const noBundle = { path: 'plugins/0/package.json', data: Buffer.from(JSON.stringify({ name: 'demo-plugin', version: '1.2.3' })) }
  assert.throws(() => parseImportArchive(archiveOf(manifest, [noBundle, files[1]])), /不是可安装的 dsh 组合包/u)
  assert.throws(() => parseImportArchive(Buffer.from('not gzip')), /gzip/u)
})

test('parseTar refuses links and a missing end marker', () => {
  const tar = tarFrom([{ path: 'file.txt', data: Buffer.from('payload') }])
  const link = Buffer.from(tar)
  link[156] = '2'.charCodeAt(0)
  link.fill(0x20, 148, 156)
  let sum = 0
  for (let index = 0; index < 512; index += 1) sum += link[index]
  link.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii')
  link[154] = 0
  link[155] = 0x20
  assert.throws(() => parseTar(link), /regular file or directory/u)
  assert.throws(() => parseTar(tar.subarray(0, tar.length - 1024)), /no end marker/u)
})

test('parseImportArchive refuses duplicate paths and out-of-range plugin files', () => {
  const manifest = demoManifest()
  const files = demoFiles()
  assert.throws(() => parseImportArchive(archiveOf(manifest, [...files, files[0]])), /重复的文件路径/u)
  assert.throws(() => parseImportArchive(archiveOf(manifest, [{ path: 'plugins/1/package.json', data: files[0].data }])), /清单未列出/u)
})

test('isJsonValue accepts only JSON values and rejects cycles', () => {
  assert.equal(isJsonValue({ a: [1, 'x', null, true] }), true)
  assert.equal(isJsonValue({ a: () => 1 }), false)
  assert.equal(isJsonValue({ a: undefined }), false)
  assert.equal(isJsonValue({ a: Number.NaN }), false)
  assert.equal(isJsonValue({ a: new Date() }), false)
  const cycle = {}
  cycle.self = cycle
  assert.equal(isJsonValue(cycle), false)
  assert.equal(isJsonValue(JSON.parse('{"__proto__":{"x":1}}')), false)
})

test('rowsForBundle exports only owned rows with a profile override', () => {
  const bundle = {
    name: 'demo-plugin',
    rows: [{ rowId: 'demo-row', moduleName: 'demo-plugin' }, { rowId: 'other-row', moduleName: 'demo-plugin' }],
  }
  const configuration = [
    { entry: { options: { id: 'demo-row', name: 'demo-plugin' } }, override: { columns: 6 }, inherited: {}, inserted: false },
    { entry: { options: { id: 'other-row', name: 'demo-plugin' } }, override: {}, inherited: {}, inserted: false },
    { entry: { options: { id: 'demo-row', name: 'different-module' } }, override: { x: 1 }, inherited: {}, inserted: false },
    { entry: { options: { id: 'foreign-row', name: 'demo-plugin' } }, override: { y: 2 }, inherited: {}, inserted: false },
  ]
  assert.deepEqual(rowsForBundle(bundle, configuration), [{ id: 'demo-row', name: 'demo-plugin', config: { columns: 6 } }])
  assert.throws(() => rowsForBundle(bundle, [
    { entry: { options: { id: 'demo-row', name: 'demo-plugin' } }, override: { fn: () => 1 } },
  ]), /非 JSON/u)
})

test('Host export, import, and config routes round-trip one plugin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-export-'))
  try {
    const source = join(root, 'source')
    const packageDir = join(source, 'node_modules', 'demo-plugin')
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), packageJsonOf('demo-plugin', '1.2.3'))
    await writeFile(join(packageDir, 'index.js'), 'export function apply() {}\n')
    await writeFile(join(packageDir, 'cordis.patch.yml'), '- insert: []\n')
    const rowConfig = { columns: 6, nested: { ok: true } }
    const bundle = {
      name: 'demo-plugin', version: '1.2.3', installed: true, official: false, availability: 'profile',
      source: 'demo-plugin@1.2.3', rows: [{ rowId: 'demo-row', moduleName: 'demo-plugin' }], overrides: [],
    }
    const configuration = [{
      entry: { options: { id: 'demo-row', name: 'demo-plugin' } }, override: rowConfig, inherited: {}, inserted: false,
    }]
    const exportResponse = await answerExport(new Request('http://host/api/plugin-update-manager/export', {
      method: 'POST', body: JSON.stringify({ names: ['demo-plugin'] }),
    }), fakeContext(source, [bundle], configuration))
    assert.equal(exportResponse.status, 200)
    assert.match(exportResponse.headers.get('content-type') ?? '', /application\/gzip/u)
    assert.match(exportResponse.headers.get('content-disposition') ?? '', /filename="dsh-plugins-1-/u)
    const archive = Buffer.from(await exportResponse.arrayBuffer())

    const target = join(root, 'target')
    const importResponse = await answerImport(new Request('http://host/api/plugin-update-manager/import', {
      method: 'POST', body: archive,
    }), fakeContext(target, []))
    assert.equal(importResponse.status, 200)
    const imported = await importResponse.json()
    assert.equal(imported.plugins.length, 1)
    assert.equal(imported.plugins[0].name, 'demo-plugin')
    assert.deepEqual(imported.plugins[0].rows, [{ id: 'demo-row', name: 'demo-plugin', config: rowConfig }])
    assert.match(await readFile(join(imported.plugins[0].fallbackSpec, 'index.js'), 'utf8'), /apply/u)

    const edits = []
    const editor = {
      configuration: () => configuration,
      editRow: async (entry, change) => { edits.push({ id: entry.options.id, config: change() }) },
    }
    const configContext = {
      get(key) {
        if (key === 'pluginManager') return { listBundles: async () => [bundle] }
        if (key === 'configEditor') return editor
        return undefined
      },
    }
    const configResponse = await answerImportConfig(new Request('http://host/api/plugin-update-manager/import-config', {
      method: 'POST',
      body: JSON.stringify({
        name: 'demo-plugin',
        rows: [imported.plugins[0].rows[0], { id: 'foreign-row', name: 'demo-plugin', config: { bad: true } }],
      }),
    }), configContext)
    assert.equal(configResponse.status, 200)
    const config = await configResponse.json()
    assert.equal(config.applied, 1)
    assert.deepEqual(config.skipped, [{ id: 'foreign-row', reason: 'not-owned' }])
    assert.deepEqual(edits, [{ id: 'demo-row', config: rowConfig }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Host import refuses malformed archives and configuration for a missing plugin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-import-'))
  try {
    const context = fakeContext(root, [])
    const badImport = await answerImport(new Request('http://host/api/plugin-update-manager/import', {
      method: 'POST', body: Buffer.from('not gzip'),
    }), context)
    assert.equal(badImport.status, 400)
    assert.equal((await badImport.json()).ok, false)
    const selfExport = await answerExport(new Request('http://host/api/plugin-update-manager/export', {
      method: 'POST', body: JSON.stringify({ names: ['dsh-plugin-update-manager'] }),
    }), context)
    assert.equal(selfExport.status, 400)
    const selfArchive = archiveOf(demoManifest([demoPluginSpec({
      name: 'dsh-plugin-update-manager', source: undefined, rows: [],
    })]), [{ path: 'plugins/0/package.json', data: packageJsonOf('dsh-plugin-update-manager', '1.2.3') }])
    const selfImport = await answerImport(new Request('http://host/api/plugin-update-manager/import', {
      method: 'POST', body: selfArchive,
    }), context)
    assert.equal(selfImport.status, 400)
    assert.equal((await selfImport.json()).code, 'self-import')
    const missingExport = await answerExport(new Request('http://host/api/plugin-update-manager/export', {
      method: 'POST', body: JSON.stringify({ names: ['missing-plugin'] }),
    }), context)
    assert.equal(missingExport.status, 400)
    const officialContext = fakeContext(root, [{
      name: 'official-demo', installed: true, official: true, availability: 'profile',
      source: 'official-demo@1.0.0', rows: [], overrides: [],
    }])
    const officialExport = await answerExport(new Request('http://host/api/plugin-update-manager/export', {
      method: 'POST', body: JSON.stringify({ names: ['official-demo'] }),
    }), officialContext)
    assert.equal(officialExport.status, 400)
    assert.equal((await officialExport.json()).code, 'not-third-party')
    const mismatchDir = join(root, 'node_modules', 'mismatch-plugin')
    await mkdir(mismatchDir, { recursive: true })
    await writeFile(join(mismatchDir, 'package.json'), packageJsonOf('mismatch-plugin', '9.9.9'))
    const mismatchContext = fakeContext(root, [{
      name: 'mismatch-plugin', version: '1.0.0', installed: true, official: false, availability: 'profile',
      source: 'mismatch-plugin@1.0.0', rows: [], overrides: [],
    }])
    const mismatch = await answerExport(new Request('http://host/api/plugin-update-manager/export', {
      method: 'POST', body: JSON.stringify({ names: ['mismatch-plugin'] }),
    }), mismatchContext)
    assert.equal(mismatch.status, 409)
    const missingConfig = await answerImportConfig(new Request('http://host/api/plugin-update-manager/import-config', {
      method: 'POST', body: JSON.stringify({ name: 'missing-plugin', rows: [] }),
    }), context)
    assert.equal(missingConfig.status, 409)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Host import cleanup removes unused directories and keeps referenced ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-cleanup-'))
  try {
    const imports = join(root, '.dsh-plugin-imports')
    const unused = join(imports, 'pkg-unused-aaa')
    const used = join(imports, 'pkg-used-bbb')
    const relativeUsed = join(imports, 'pkg-rel-eee')
    const outside = join(root, 'outside')
    const notPkg = join(imports, 'notpkg')
    const linked = join(imports, 'pkg-linked-fff')
    await mkdir(unused, { recursive: true })
    await mkdir(used, { recursive: true })
    await mkdir(relativeUsed, { recursive: true })
    await mkdir(outside, { recursive: true })
    await mkdir(notPkg, { recursive: true })
    await symlink(outside, linked)
    await writeFile(join(root, 'package.json'), JSON.stringify({
      dependencies: { 'used-plugin': `link:${used}`, 'rel-plugin': 'file:.dsh-plugin-imports/pkg-rel-eee' },
    }))
    const response = await answerImportCleanup(new Request('http://host/api/plugin-update-manager/import-cleanup', {
      method: 'POST', body: JSON.stringify({ dirs: [unused, used, relativeUsed, outside, notPkg, linked] }),
    }), fakeContext(root, []))
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.removed, 1)
    assert.deepEqual(body.kept, [used, relativeUsed])
    assert.deepEqual(body.skipped, [outside, notPkg, linked])
    await assert.rejects(stat(unused))
    assert.equal((await stat(used)).isDirectory(), true)
    assert.equal((await stat(relativeUsed)).isDirectory(), true)
    assert.equal((await stat(outside)).isDirectory(), true)
    assert.equal((await stat(notPkg)).isDirectory(), true)
    assert.equal((await lstat(linked)).isSymbolicLink(), true)

    const other = join(imports, 'pkg-other-ccc')
    await mkdir(other, { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { unknown: 'workspace:*' } }))
    const workspaceBlocked = await answerImportCleanup(new Request('http://host/api/plugin-update-manager/import-cleanup', {
      method: 'POST', body: JSON.stringify({ dirs: [other] }),
    }), fakeContext(root, []))
    assert.equal(workspaceBlocked.status, 502)
    assert.equal((await stat(other)).isDirectory(), true)
    await writeFile(join(root, 'package.json'), '{not json')
    const blocked = await answerImportCleanup(new Request('http://host/api/plugin-update-manager/import-cleanup', {
      method: 'POST', body: JSON.stringify({ dirs: [other] }),
    }), fakeContext(root, []))
    assert.equal(blocked.status, 502)
    assert.equal((await stat(other)).isDirectory(), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
