/**
 * Unit tests for the Host half's pure helpers. Run with `npm test` or `node --test scripts/test-host.mjs`.
 *
 * Importing index.js only defines the plugin (its `apply` is invoked by the Loader), so the exported helpers can be
 * tested without a running Host.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  changelogSection, chatEndpoint, compareVersions, githubRepo, isPackageName, isPrivateEndpoint, isUsableBaseUrl, isVersion,
  keyFingerprint, readJsonBody, versionOfTag,
} from '../index.js'

test('compareVersions orders releases and prereleases', () => {
  assert.ok(compareVersions('0.4.8', '0.4.9') < 0)
  assert.ok(compareVersions('0.4.9', '0.4.8') > 0)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.ok(compareVersions('1.0.0-rc.1', '1.0.0') < 0)
  assert.ok(compareVersions('1.0.0-beta.2', '1.0.0-beta.10') < 0)
  assert.ok(compareVersions('1.2', '1.10') < 0)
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
  assert.equal(versionOfTag('nightly'), undefined)
})

test('changelogSection extracts a named section, with or without a colon', () => {
  const readme = '# Title\n\n## Changelog\n\n- one\n\n## License\nMIT'
  assert.equal(changelogSection(readme), '## Changelog\n\n- one\n\n')
  assert.equal(changelogSection('## Changelog:\n- two'), '## Changelog:\n- two')
  assert.equal(changelogSection('### 更新日志\n- 中文'), '### 更新日志\n- 中文')
  assert.equal(changelogSection('no section here'), '')
})

test('isPrivateEndpoint covers loopback, private ranges, and IPv6 literals', () => {
  for (const url of [
    'http://127.0.0.1/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.1/',
    'http://192.168.1.1/', 'http://100.64.0.1/', 'http://169.254.1.1/', 'http://0.0.0.0/',
    'http://localhost:8080/', 'http://box.local/',
    'http://[::1]/', 'http://[::]/', 'http://[::2]/', 'http://[fe80::1]/', 'http://[fd00::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::7f00:1]/', 'http://[::ffff:0:7f00:1]/',
    'http://[2002:7f00:1::]/', 'http://[64:ff9b::7f00:1]/',
  ]) {
    assert.equal(isPrivateEndpoint(url), true, url)
  }
  for (const url of [
    'https://api.deepseek.com/v1', 'https://api.openai.com/v1', 'https://fdic.gov/',
    'http://172.32.0.1/', 'http://192.169.0.1/', 'http://11.0.0.1/',
  ]) {
    assert.equal(isPrivateEndpoint(url), false, url)
  }
})

test('isUsableBaseUrl accepts only https on public hosts', () => {
  assert.equal(isUsableBaseUrl('https://api.deepseek.com/v1'), true)
  assert.equal(isUsableBaseUrl('https://api.example.com/v1'), true)
  assert.equal(isUsableBaseUrl('http://api.example.com/v1'), false)
  assert.equal(isUsableBaseUrl('https://127.0.0.1/v1'), false)
  assert.equal(isUsableBaseUrl('https://[::1]/v1'), false)
  assert.equal(isUsableBaseUrl('not a url'), false)
})

test('chatEndpoint normalises the configured base URL', () => {
  assert.equal(chatEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions')
  assert.equal(chatEndpoint('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/chat/completions')
  assert.equal(chatEndpoint('https://host/v1/chat/completions'), 'https://host/v1/chat/completions')
})

test('keyFingerprint is stable, short, and key-dependent', () => {
  const first = keyFingerprint('sk-test-value')
  assert.equal(first, keyFingerprint('sk-test-value'))
  assert.notEqual(first, keyFingerprint('sk-other-value'))
  assert.equal(first.length, 16)
  assert.match(first, /^[0-9a-f]+$/u)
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

test('isPackageName and isVersion validate request parameters', () => {
  assert.equal(isPackageName('dsh-pet'), true)
  assert.equal(isPackageName('@scope/name'), true)
  assert.equal(isPackageName('Upper'), false)
  assert.equal(isPackageName('bad name'), false)
  assert.equal(isVersion('0.4.9'), true)
  assert.equal(isVersion('0.4.9-rc.1'), true)
  assert.equal(isVersion('0.4'), false)
})
