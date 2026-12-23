/**
 * Browser-bundle tests without a browser: load client.js with a minimal React hook stub, capture the tab component,
 * and exercise its render states and the import action against a fake Remote and Host route.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trustedInstallSource } from '../archive.js'

let blueprint
globalThis.window = { __ModuleLoader__: { load(value) { blueprint = value } } }
await import(new URL('../client.js', import.meta.url).href)

function reactStub() {
  return {
    createElement(type, props, ...children) {
      const flat = []
      const push = value => {
        if (Array.isArray(value)) value.forEach(push)
        else flat.push(value)
      }
      children.forEach(push)
      return { type, props: props || {}, children: flat }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useRef(initial) {
      return { current: initial === undefined ? null : initial }
    },
  }
}

function createHarness(remote) {
  const registrations = []
  const t = key => key
  const ctx = {
    effect() { return () => {} },
    locale: { register: () => () => {}, bind: () => t },
    remote: remote || { $on: () => () => {}, pluginManager: {}, pluginInventory: {} },
    on: () => () => {},
    slots: {
      inject(_key, callback) { callback() },
      register(reg, component) { registrations.push({ reg, component }); return () => {} },
    },
  }
  const mod = blueprint.factory(name => {
    if (name === 'react') return reactStub()
    throw new Error(`unexpected require ${name}`)
  })
  mod.apply(ctx)
  const { reg, component } = registrations[0]
  const { store, actions } = reg.inject()
  return { reg, component, store, actions, translate: t }
}

const expand = node => {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }))
  return { ...node, children: (node.children || []).map(expand) }
}

const textOf = node => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

const buttonsOf = node => {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(buttonsOf)
  const own = node.type === 'button' ? [textOf(node)] : []
  return own.concat((node.children || []).flatMap(buttonsOf))
}

const baseRows = () => [
  { name: 'demo-a', version: '1.0.0', candidate: { version: '1.1.0' }, check: { state: 'ok' } },
  { name: 'demo-b', version: '1.0.0', check: { state: 'ok' } },
]

function render(harness, state) {
  harness.store.set({
    ...harness.store.get(),
    phase: 'ready', rows: baseRows(), selection: {}, running: null,
    exporting: false, importOp: undefined,
    ...state,
  })
  return expand(harness.component({
    store: harness.store, actions: harness.actions, translate: harness.translate,
  }))
}

const preview = {
  phase: 'preview',
  fileName: 'demo.tar.gz',
  plugins: [{ name: 'demo-a', version: '1.1.0', source: 'demo-a@1.1.0', rows: [{ id: 'r1', name: 'demo-a', config: {} }], fallbackSpec: '/tmp/fallback' }],
  results: { 'demo-a': { state: 'pending' } },
}

test('client registers the updates tab and renders export/import controls', () => {
  const harness = createHarness()
  assert.deepEqual(harness.reg.id, 'updates')
  const readyButtons = buttonsOf(render(harness, {}))
  for (const label of ['exportSelected', 'importButton', 'updateSelected', 'updateAll']) {
    assert.ok(readyButtons.includes(label), `missing ${label}`)
  }
  assert.equal(readyButtons.includes('settings'), false)
  const previewButtons = buttonsOf(render(harness, { importOp: preview }))
  assert.ok(previewButtons.includes('importStart'))
  assert.ok(previewButtons.includes('importCancel'))
  const runningButtons = buttonsOf(render(harness, {
    importOp: { ...preview, phase: 'running', currentIndex: 0, results: { 'demo-a': { state: 'installing' } } },
  }))
  assert.equal(runningButtons.includes('importStart'), false)
  const done = render(harness, {
    importOp: {
      ...preview,
      phase: 'done',
      results: {
        'demo-a': {
          state: 'failed', detail: 'boom', pendingBuilds: ['esbuild'], viaFallback: true,
          config: { applied: 1, skipped: [{ id: 'r2', reason: 'row-not-active' }], errors: [{ id: 'r3', message: 'bad' }] },
        },
      },
    },
  })
  const doneButtons = buttonsOf(done)
  assert.ok(doneButtons.includes('allowBuilds'))
  assert.ok(doneButtons.includes('importClose'))
  assert.match(textOf(done), /importDone/u)
  assert.match(textOf(done), /importItemViaFallback/u)
})

test('client renders raw release notes, their source, and a retry action', () => {
  const harness = createHarness()
  const ready = render(harness, {
    rows: [{
      name: 'demo-a', version: '1.0.0', candidate: { version: '1.1.0' }, check: { state: 'ok' },
      notes: { phase: 'ready', text: '## 1.1.0\n- direct note text', source: 'github-release' },
    }],
  })
  const readyText = textOf(ready)
  assert.match(readyText, /## 1\.1\.0\n- direct note text/u)
  assert.match(readyText, /notesSource/u)
  const failed = render(harness, {
    rows: [{
      name: 'demo-a', version: '1.0.0', candidate: { version: '1.1.0' }, check: { state: 'ok' },
      notes: { phase: 'failed', reason: 'network down' },
    }],
  })
  assert.ok(buttonsOf(failed).includes('notesRetry'))
  assert.match(textOf(failed), /notesFailed/u)
  const none = render(harness, {
    rows: [{
      name: 'demo-a', version: '1.0.0', candidate: { version: '1.1.0' }, check: { state: 'ok' },
      notes: { phase: 'none' },
    }],
  })
  assert.match(textOf(none), /notesNone/u)
})

test('retrying one row does not cancel notes still loading on another row', async () => {
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  globalThis.document = { baseURI: 'http://dsh.test/' }
  const pending = new Map()
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body.name)
    if (body.name === 'demo-b') {
      return await new Promise(resolve => { pending.set('demo-b', resolve) })
    }
    if (body.name === 'demo-a' && calls.filter(name => name === 'demo-a').length === 1) {
      return new Response(JSON.stringify({ ok: false, message: 'rate limited' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ ok: true, text: `## notes for ${body.name}`, source: 'github-release' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  const remote = {
    $on: () => () => {},
    pluginManager: {
      listBundles: async () => ({
        ok: true,
        value: [
          { name: 'demo-a', installed: true, official: false, availability: 'profile', version: '1.0.0' },
          { name: 'demo-b', installed: true, official: false, availability: 'profile', version: '1.0.0' },
        ],
      }),
      listVersions: async () => ({
        ok: true,
        value: { status: 'listed', versions: [{ version: '1.1.0', bundle: true, tags: [] }] },
      }),
    },
    pluginInventory: { list: async () => ({ ok: true, value: { managementAvailable: true } }) },
  }
  const harness = createHarness(remote)
  try {
    await harness.actions.refresh(true)
    for (let index = 0; index < 50 && calls.length < 2; index += 1) await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual([...calls].sort(), ['demo-a', 'demo-b'])
    for (let index = 0; index < 50 && harness.store.get().rows.find(row => row.name === 'demo-a').notes?.phase !== 'failed'; index += 1) await new Promise(resolve => setTimeout(resolve, 5))
    const rowA = harness.store.get().rows.find(row => row.name === 'demo-a')
    assert.equal(rowA.notes.phase, 'failed')
    await harness.actions.notesRetry(rowA)
    const resolveB = pending.get('demo-b')
    assert.ok(resolveB, 'demo-b request should still be pending')
    resolveB(new Response(JSON.stringify({ ok: true, text: '## notes for demo-b', source: 'github-release' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
    await new Promise(resolve => setTimeout(resolve, 20))
    const rows = harness.store.get().rows
    assert.equal(rows.find(row => row.name === 'demo-a').notes.phase, 'ready')
    assert.equal(rows.find(row => row.name === 'demo-b').notes.phase, 'ready')
    assert.equal(rows.find(row => row.name === 'demo-b').notes.text, '## notes for demo-b')
  } finally {
    globalThis.fetch = originalFetch
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
})

test('client fetches notes from the notes route and stores the raw text', async () => {
  const harness = createHarness()
  const requests = []
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  globalThis.document = { baseURI: 'http://dsh.test/' }
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: init && init.body })
    return new Response(JSON.stringify({ ok: true, text: '## 1.1.0\n- fetched note', source: 'readme-changelog' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    render(harness, {})
    const row = harness.store.get().rows.find(item => item.name === 'demo-a')
    await harness.actions.notesRetry(row)
    assert.equal(requests.length, 1)
    assert.match(requests[0].url, /\/api\/plugin-update-manager\/notes$/u)
    assert.deepEqual(JSON.parse(requests[0].body), { name: 'demo-a', from: '1.0.0', to: '1.1.0' })
    const updated = harness.store.get().rows.find(item => item.name === 'demo-a')
    assert.deepEqual(updated.notes, { phase: 'ready', text: '## 1.1.0\n- fetched note', source: 'readme-changelog' })
  } finally {
    globalThis.fetch = originalFetch
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
})

test('select all covers non-updatable rows as well', () => {
  const harness = createHarness()
  render(harness, {})
  harness.actions.selectAll(true)
  assert.deepEqual(harness.store.get().selection, { 'demo-a': true, 'demo-b': true })
})

function importRemote(state, setEnabled) {
  const calls = []
  const bundleCalls = []
  const attempts = { count: 0 }
  const remote = {
    $on: () => () => {},
    pluginManager: {
      listBundles: async () => ({ ok: true, value: [] }),
      listVersions: async () => ({ ok: true, value: { status: 'listed', versions: [] } }),
      installBundle: async (spec, options) => {
        calls.push({ spec, options })
        attempts.count += 1
        return state(attempts.count, spec, options)
      },
      setBundleEnabled: async (name, enabled) => {
        bundleCalls.push({ name, enabled })
        return setEnabled ? setEnabled(name, enabled) : { ok: true, value: { application: 'applied' } }
      },
    },
    pluginInventory: { list: async () => ({ ok: true, value: { managementAvailable: true } }) },
  }
  return { remote, calls, bundleCalls }
}

test('start import installs the source spec and restores row configuration', async () => {
  const { remote, calls } = importRemote(() => ({ ok: true, value: { application: 'applied' } }))
  const harness = createHarness(remote)
  const requests = []
  const cleanups = []
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  globalThis.document = { baseURI: 'http://dsh.test/' }
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/import-cleanup')) {
      cleanups.push({ url: String(url), body: init && init.body })
      return new Response(JSON.stringify({ ok: true, removed: 1, kept: [], skipped: [] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    requests.push({ url: String(url), body: init && init.body })
    return new Response(JSON.stringify({ ok: true, applied: 1, skipped: [], errors: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    render(harness, {
      importOp: {
        ...preview,
        plugins: [{
          name: 'demo-plugin', version: '1.2.3', source: 'demo-plugin@1.2.3',
          rows: [{ id: 'demo-row', name: 'demo-plugin', config: { columns: 6 } }], fallbackSpec: '/tmp/fallback',
        }],
        results: { 'demo-plugin': { state: 'pending' } },
      },
    })
    await harness.actions.startImport()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].spec, 'demo-plugin@1.2.3')
    assert.deepEqual(calls[0].options.expected, { name: 'demo-plugin', version: '1.2.3' })
    assert.equal(requests.length, 1)
    assert.match(requests[0].url, /\/api\/plugin-update-manager\/import-config$/u)
    assert.deepEqual(JSON.parse(requests[0].body), {
      name: 'demo-plugin',
      rows: [{ id: 'demo-row', name: 'demo-plugin', config: { columns: 6 } }],
    })
    assert.equal(cleanups.length, 1)
    assert.deepEqual(JSON.parse(cleanups[0].body), { dirs: ['/tmp/fallback'] })
    const result = harness.store.get().importOp.results['demo-plugin']
    assert.equal(result.state, 'done')
    assert.equal(result.config.applied, 1)
    assert.equal(harness.store.get().importOp.phase, 'done')
  } finally {
    globalThis.fetch = originalFetch
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
})

test('import falls back to the bundled package and retries pending builds', async () => {
  const { remote, calls } = importRemote((attempt) => attempt === 1
    ? { ok: true, value: { application: 'failed', error: { code: 'operation-error', diagnostic: 'network down' } } }
    : { ok: true, value: { application: 'applied' } })
  const harness = createHarness(remote)
  render(harness, {
    importOp: {
      ...preview,
      plugins: [{
        name: 'demo-plugin', version: '1.2.3', source: 'demo-plugin@1.2.3', rows: [], fallbackSpec: '/tmp/fallback',
      }],
      results: { 'demo-plugin': { state: 'pending' } },
    },
  })
  await harness.actions.startImport()
  assert.deepEqual(calls.map(call => call.spec), ['demo-plugin@1.2.3', '/tmp/fallback'])
  const result = harness.store.get().importOp.results['demo-plugin']
  assert.equal(result.state, 'done')
  assert.equal(result.viaFallback, true)

  const pending = importRemote((attempt) => attempt === 1
    ? { ok: true, value: { application: 'failed', error: { code: 'operation-error', diagnostic: 'build blocked' }, pendingBuilds: ['esbuild'] } }
    : { ok: true, value: { application: 'applied' } })
  const retryHarness = createHarness(pending.remote)
  render(retryHarness, {
    importOp: {
      ...preview,
      plugins: [{
        name: 'demo-plugin', version: '1.2.3', source: 'demo-plugin@1.2.3', rows: [], fallbackSpec: '/tmp/fallback',
      }],
      results: { 'demo-plugin': { state: 'pending' } },
    },
  })
  await retryHarness.actions.startImport()
  assert.equal(retryHarness.store.get().importOp.results['demo-plugin'].state, 'failed')
  assert.deepEqual(retryHarness.store.get().importOp.results['demo-plugin'].pendingBuilds, ['esbuild'])
  assert.equal(pending.calls.length, 1)
  await retryHarness.actions.retryImport('demo-plugin', ['esbuild'])
  assert.equal(pending.calls.length, 2)
  assert.deepEqual(pending.calls[1].options.approvedBuilds, ['esbuild'])
  assert.equal(retryHarness.store.get().importOp.results['demo-plugin'].state, 'done')
})

test('import ignores a source that is not a registry or pinned-Git spec', async () => {
  const { remote, calls } = importRemote(() => ({ ok: true, value: { application: 'applied' } }))
  const harness = createHarness(remote)
  render(harness, {
    importOp: {
      ...preview,
      plugins: [{
        name: 'demo-plugin', version: '1.2.3', source: 'https://example.com/demo-plugin-1.2.3.tgz',
        rows: [], fallbackSpec: '/tmp/fallback',
      }],
      results: { 'demo-plugin': { state: 'pending' } },
    },
  })
  await harness.actions.startImport()
  assert.deepEqual(calls.map(call => call.spec), ['/tmp/fallback'])
})

test('import keeps a disabled plugin disabled after installing it', async () => {
  const { remote, bundleCalls } = importRemote(() => ({ ok: true, value: { application: 'applied' } }))
  const harness = createHarness(remote)
  render(harness, {
    importOp: {
      ...preview,
      plugins: [{
        name: 'demo-plugin', version: '1.2.3', source: 'demo-plugin@1.2.3', enabled: false, rows: [], fallbackSpec: '/tmp/fallback',
      }],
      results: { 'demo-plugin': { state: 'pending' } },
    },
  })
  await harness.actions.startImport()
  assert.deepEqual(bundleCalls, [{ name: 'demo-plugin', enabled: false }])
  assert.equal(harness.store.get().importOp.results['demo-plugin'].state, 'done')
})

test('import reports disable warnings for restart, override, and failure', async () => {
  const cases = [
    [{ ok: true, value: { application: 'restart-required' } }, 'importDisableRestart'],
    [{ ok: true, value: { application: 'overridden' } }, 'importDisableOverridden'],
    [{ ok: true, value: { application: 'failed', error: { code: 'operation-error', diagnostic: 'nope' } } }, 'importDisableFailed'],
  ]
  for (const [answer, warning] of cases) {
    const { remote } = importRemote(() => ({ ok: true, value: { application: 'applied' } }), () => answer)
    const harness = createHarness(remote)
    render(harness, {
      importOp: {
        ...preview,
        plugins: [{
          name: 'demo-plugin', version: '1.2.3', source: 'demo-plugin@1.2.3', enabled: false, rows: [], fallbackSpec: '/tmp/fallback',
        }],
        results: { 'demo-plugin': { state: 'pending' } },
      },
    })
    await harness.actions.startImport()
    assert.equal(harness.store.get().importOp.results['demo-plugin'].warning, warning)
  }
})

test('client source acceptance matches the Host source policy', async () => {
  const commit = 'a'.repeat(40)
  const cases = [
    { source: 'demo-plugin@1.2.3', accepted: true },
    { source: `github:o/r#${commit}`, accepted: true },
    { source: `github:o/r#${commit}&path:sub`, accepted: true },
    { source: `git+https://example.com/o/r.git#${commit}`, accepted: true },
    { source: `https://example.com/o/r#${commit}`, accepted: true },
    { source: 'demo-plugin', accepted: false },
    { source: 'demo-plugin@1.2.4', accepted: false },
    { source: 'https://example.com/pkg.tgz', accepted: false },
    { source: `https://example.com/one#${commit}`, accepted: false },
    { source: 'github:o/r#v1.2.3', accepted: false },
    { source: 'file:/tmp/x', accepted: false },
    { source: 'npm:alias', accepted: false },
    { source: `github:o/r#${commit}&path:../x`, accepted: false },
  ]
  for (const item of cases) {
    const { remote, calls } = importRemote(() => ({ ok: true, value: { application: 'applied' } }))
    const harness = createHarness(remote)
    render(harness, {
      importOp: {
        ...preview,
        plugins: [{
          name: 'demo-plugin', version: '1.2.3', source: item.source, rows: [], fallbackSpec: '/tmp/fallback',
        }],
        results: { 'demo-plugin': { state: 'pending' } },
      },
    })
    await harness.actions.startImport()
    assert.equal(trustedInstallSource('demo-plugin', '1.2.3', item.source) !== undefined, item.accepted, item.source)
    assert.equal(calls[0].spec, item.accepted ? item.source : '/tmp/fallback', item.source)
  }
})

test('cancel and close ask the Host to clean up unpacked import directories', async () => {
  const harness = createHarness()
  const cleanups = []
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  globalThis.document = { baseURI: 'http://dsh.test/' }
  globalThis.fetch = async (url, init) => {
    cleanups.push({ url: String(url), body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ ok: true, removed: 0, kept: [], skipped: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    render(harness, { importOp: preview })
    await harness.actions.cancelImport()
    assert.equal(harness.store.get().importOp, undefined)
    assert.equal(cleanups.length, 1)
    assert.match(cleanups[0].url, /\/api\/plugin-update-manager\/import-cleanup$/u)
    assert.deepEqual(cleanups[0].body, { dirs: ['/tmp/fallback'] })
    render(harness, {
      importOp: { ...preview, phase: 'done', results: { 'demo-a': { state: 'failed', detail: 'boom' } } },
    })
    await harness.actions.closeImport()
    assert.equal(harness.store.get().importOp, undefined)
    assert.equal(cleanups.length, 2)
    assert.deepEqual(cleanups[1].body, { dirs: ['/tmp/fallback'] })
  } finally {
    globalThis.fetch = originalFetch
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
})
