/**
 * Browser half of the update-all bundle: a tab on the Plugins page that looks for newer versions of every
 * registry-installed plugin in the current profile and updates them all, one after another, through the shared
 * `pluginManager` Remote.
 *
 * The tab is a plain-JavaScript page bundle (no build step), so the component uses React.createElement and the panel
 * styles use the theme tokens the Plugins page already paints with.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-update-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'dshUpdateAll'

    /** Host routes: same-origin relative URLs, so the browser attaches its DSH cookie automatically. */
    const SUMMARY_ROUTE = 'api/plugin-update-manager/summary'
    const CONFIG_ROUTE = 'api/plugin-update-manager/config'
    const TEST_ROUTE = 'api/plugin-update-manager/test'

    /**
     * Call a Host route: resolve it against the page first (so a sub-path deployment keeps its prefix), then retry
     * against the site root when the relative form does not reach the route.
     */
    async function hostFetch(target, init) {
      const relative = new URL(target, document.baseURI)
      const response = await fetch(relative, init)
      const type = response.headers.get('content-type') ?? ''
      const reached = response.status !== 404 && response.status !== 405 && type.includes('application/json')
      if (reached) return response
      const origin = new URL(target, new URL('/', document.baseURI))
      if (origin.href === relative.href) return response
      return fetch(origin, init)
    }

    /** This bundle's own package name: updating it would replace these very files, so it stays out of the queue. */
    const SELF = 'dsh-plugin-update-manager'

    /** How many version checks run at once: each is an npm registry round trip and Host-side lookups already fan out,
     *  so a moderate overlap avoids pnpm subprocess spikes. */
    const CHECK_CONCURRENCY = 4

    /** Version lists stay fresh for this long, so a post-update refresh does not re-query every package. */
    const VERSION_CACHE_TTL_MS = 60 * 1000
    const versionCache = new Map()

    /** Whether this host's `listBundles` takes an options argument: unknown until the first call probes both forms. */
    let listBundlesTakesOptions

    /* ------------------------------------------------------------------ store */

    /** A minimal external store: `get` reads it, `subscribe` keeps a component current, `set` publishes the next state. */
    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        get: () => state,
        set: (next) => {
          state = next
          for (const listener of listeners) listener()
        },
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    /** Bind a store to component state. */
    function useStore(store) {
      const [state, setState] = React.useState(store.get)
      React.useEffect(() => {
        setState(store.get())
        return store.subscribe(() => setState(store.get()))
      }, [store])
      return state
    }

    /** If the remote answered with a failure, throw the text the page shows. */
    function unwrap(answer) {
      if (answer && answer.ok) return answer.value
      const reason = answer && answer.error ? answer.error.message : undefined
      throw new Error(reason || 'remote call failed')
    }

    /** A request id for the Host's update progress; crypto is present in every supported page. */
    function requestId() {
      const crypto = window.crypto
      if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      return `update-all-${Date.now()}-${Math.random().toString(16).slice(2)}`
    }

    /**
     * The version an update offers first: the newest one that declares a bundle, accepts the running DSH version,
     * and is neither deprecated nor a prerelease.
     */
    function updateCandidate(list) {
      if (!list || list.status !== 'listed') return undefined
      return list.versions.find(version => version.bundle && version.incompatible === undefined
        && version.deprecated === undefined && !version.prerelease)
    }

    /** Why a listing refused to name newer versions, as short text the row can show. */
    function refusalText(list, t) {
      if (!list) return t('whyUnknown')
      switch (list.problem) {
        case 'not-updatable': return t('whyNotUpdatable')
        case 'not-found': return t('whyNotFound')
        case 'network': return t('whyNetwork')
        default: return list.reason ? String(list.reason) : t('whyUnknown')
      }
    }

    /* ---------------------------------------------------------------- locales */

    const zh = {
      tab: '插件更新管理',
      title: '插件更新管理',
      intro: '检查当前配置中所有从注册表安装的插件，并把它们一起更新到最新兼容版本。',
      check: '检查更新',
      updateAll: '全部更新',
      updateSelected: '更新所选',
      selectAll: '全选',
      selectedCount: '已选 {selected}/{total} 个',
      selectRow: '选择 {name}',
      checking: '正在检查更新…',
      loading: '正在读取插件…',
      allLatest: '全部插件都已是最新版本',
      available: '{count} 个插件可更新',
      partial: '{count} 个插件可更新，{failed} 个检查失败',
      partialNone: '没有可更新的插件，但有 {failed} 个检查失败',
      checkedAt: '检查于 {time}',
      noPlugins: '当前配置中没有从注册表安装的第三方插件。',
      noManagement: '当前 Host 没有开启插件管理，无法更新插件。',
      pending: '待更新',
      updating: '更新中…',
      updated: '已更新',
      restart: '已更新，重启后生效',
      failed: '更新失败',
      failedKeep: '更新失败，原版本仍在',
      failedBroken: '更新失败，插件当前未安装',
      lost: '无法确认更新结果',
      lostDetail: '连接中断，插件可能已更新；刷新列表可查看当前版本。',
      restored: '目标版本未装成，已回装原版本',
      failedCheck: '检查失败',
      notRegistry: '不可自动更新',
      notRegistryDetail: '不是从 npm 注册表安装（本地目录、Git 或压缩包），需在原入口更新。',
      skipNote: '另有 {count} 个插件不是从注册表安装，无法在这里更新。',
      progress: '正在更新 {current}/{total}：{name}',
      doneCount: '已更新 {count} 个插件',
      failCount: '{count} 个更新失败',
      buildApproval: 'pnpm 拦下了构建脚本：{names}',
      buildApprovalHint: '允许后这些脚本会以你的权限运行，并保存到当前配置。',
      allowBuilds: '允许这些脚本并重试',
      whyNotUpdatable: '该插件不是从注册表安装的，无法在这里更新。',
      whyNotFound: '注册表里找不到这个包。',
      whyNetwork: '连接注册表失败。',
      whyUnknown: '检查时出错。',
      unknown: '未知错误',
      errorLoad: '读取插件列表失败：{reason}',
      note: '更新通过 dsh 插件管理器执行：先移除已安装版本，再安装目标版本；失败时会重新装回原版本。',
      settings: '摘要设置',
      settingsTitle: '更新摘要',
      settingsIntro: '检查到新版本后，用可配置的模型 API 抓取并总结更新说明，显示在插件下方。',
      settingsEnabled: '启用摘要',
      settingsBaseUrl: 'API 地址',
      settingsModel: '模型',
      settingsApiKey: 'API Key',
      settingsKeySet: '已保存：{masked}（留空保持不变）',
      settingsKeySaved: '已配置',
      settingsSavedHint: '当前保存：{baseUrl} · {model} · {key}',
      settingsBaseRejected: '已保存的 API 地址不再被允许（仅支持 https 且不能是回环或内网地址），请重新填写并保存。',
      settingsDirty: '有未保存的修改',
      settingsEmptyHint: 'API 地址与模型留空表示保持原值；清除已保存的密钥请用「清除密钥」。',
      keyReady: '密钥已配置',
      keyReadyWithSource: '密钥来自{source}',
      sourceSavedKey: '已保存的密钥',
      sourceDraftKey: '表单里填写的密钥',
      sourceDotEnv: '.env 文件中的密钥',
      sourceEnvironment: '环境变量中的密钥',
      sourceUnknown: '已保存的凭据',
      keyMissing: '未配置密钥',
      settingsKeyUnset: '填写后保存到 dsh 凭据',
      settingsClearKey: '清除密钥',
      settingsKeyCleared: '已清除保存的密钥',
      settingsKeyClearedEnv: '已移除自定义密钥；当前改用{source}中的密钥。',
      settingsNoOwnKey: '当前没有保存自定义密钥；摘要使用{source}中的密钥，无法在此清除。',
      settingsTest: '测试连接',
      settingsTesting: '测试中…',
      settingsTestOk: '连接成功（{ms} ms，使用{source}）：{reply}',
      settingsTestFailed: '测试失败：{reason}',
      settingsSave: '保存',
      settingsCancel: '取消',
      settingsSaved: '摘要设置已保存',
      settingsFailed: '保存失败：{reason}',
      settingsUnavailable: '当前 Host 没有提供摘要服务（可能不是 Web 环境）。',
      summaryLoading: '正在生成更新摘要…',
      summaryFailed: '摘要生成失败：{reason}',
      summaryNone: '未找到该版本的更新说明。',
      summarySource: '来源：{source}',
      sourceGithub: 'GitHub Releases',
      sourceReadme: 'README 更新日志',
      summaryRetry: '重试摘要',
      settingsUnauthorized: '需要登录当前 DSH 才能使用摘要（页面凭证缺失或已过期）。',
      settingsHostError: '摘要服务请求失败（HTTP {status}）：{detail}',
      settingsNetworkError: '无法连接摘要服务：{reason}',
    }

    const en = {
      tab: 'Plugin updates',
      title: 'Plugin update manager',
      intro: 'Check every registry-installed plugin of this profile and bring them all to the newest compatible version.',
      check: 'Check for updates',
      updateAll: 'Update all',
      updateSelected: 'Update selected',
      selectAll: 'Select all',
      selectedCount: '{selected}/{total} selected',
      selectRow: 'Select {name}',
      checking: 'Checking for updates…',
      loading: 'Reading plugins…',
      allLatest: 'All plugins are up to date',
      available: '{count} can be updated',
      partial: '{count} can be updated, {failed} check(s) failed',
      partialNone: 'Nothing to update, but {failed} check(s) failed',
      checkedAt: 'Checked {time}',
      noPlugins: 'This profile has no third-party plugin installed from a registry.',
      noManagement: 'This Host does not expose plugin management, so plugins cannot be updated.',
      pending: 'Ready to update',
      updating: 'Updating…',
      updated: 'Updated',
      restart: 'Updated, takes effect after restart',
      failed: 'Update failed',
      failedKeep: 'Update failed, the previous version stays',
      failedBroken: 'Update failed, the plugin is not installed now',
      lost: 'Update result unknown',
      lostDetail: 'The connection broke; the plugin may have been updated. Refresh the list to see the current version.',
      restored: 'The target version failed; the previous version is restored',
      failedCheck: 'Check failed',
      notRegistry: 'Not auto-updatable',
      notRegistryDetail: 'Not installed from an npm registry (local directory, Git, or archive); update it where it came from.',
      skipNote: '{count} more plugin(s) were not installed from a registry and cannot be updated here.',
      progress: 'Updating {current}/{total}: {name}',
      doneCount: 'Updated {count}',
      failCount: '{count} update(s) failed',
      buildApproval: 'pnpm blocked build scripts: {names}',
      buildApprovalHint: 'Allowing them runs these scripts with your permissions and saves the approval to this profile.',
      allowBuilds: 'Allow these scripts and retry',
      whyNotUpdatable: 'This plugin was not installed from a registry, so it cannot be updated here.',
      whyNotFound: 'The registry does not have this package.',
      whyNetwork: 'Connecting to the registry failed.',
      whyUnknown: 'The check failed.',
      unknown: 'Unknown error',
      errorLoad: 'Reading the plugin list failed: {reason}',
      note: 'Updates run through the dsh plugin manager: the installed version is removed, the target is installed, and a failed target restores the previous version.',
      settings: 'Summary settings',
      settingsTitle: 'Release summaries',
      settingsIntro: 'After a newer version is found, a configurable model API fetches and summarizes its release notes under the plugin.',
      settingsEnabled: 'Enable summaries',
      settingsBaseUrl: 'API base URL',
      settingsModel: 'Model',
      settingsApiKey: 'API key',
      settingsKeySet: 'Saved: {masked} (leave blank to keep it)',
      settingsKeySaved: 'configured',
      settingsSavedHint: 'Saved now: {baseUrl} · {model} · {key}',
      settingsBaseRejected: 'The saved API URL is no longer allowed (https only, no loopback or private address). Enter a new one and save.',
      settingsDirty: 'Unsaved changes',
      settingsEmptyHint: 'A blank API URL or model keeps the saved value; use Clear key to remove a stored key.',
      keyReady: 'key configured',
      keyReadyWithSource: 'key from {source}',
      sourceSavedKey: 'the saved key',
      sourceDraftKey: 'the key typed in the form',
      sourceDotEnv: 'the .env file',
      sourceEnvironment: 'the environment',
      sourceUnknown: 'the saved credential',
      keyMissing: 'no key',
      settingsKeyUnset: 'Saved to dsh credentials when filled',
      settingsClearKey: 'Clear key',
      settingsKeyCleared: 'Stored key cleared',
      settingsKeyClearedEnv: 'The custom key is removed; the key now comes from {source}.',
      settingsNoOwnKey: 'No custom key is stored; summaries use the key from {source}, which cannot be cleared here.',
      settingsTest: 'Test connection',
      settingsTesting: 'Testing…',
      settingsTestOk: 'Connected ({ms} ms, using {source}): {reply}',
      settingsTestFailed: 'Test failed: {reason}',
      settingsSave: 'Save',
      settingsCancel: 'Cancel',
      settingsSaved: 'Summary settings saved',
      settingsFailed: 'Saving failed: {reason}',
      settingsUnavailable: 'This Host does not serve summaries (the page may not be running on Web).',
      summaryLoading: 'Generating a release summary…',
      summaryFailed: 'Summary failed: {reason}',
      summaryNone: 'No release notes were found for this version.',
      summarySource: 'Source: {source}',
      sourceGithub: 'GitHub Releases',
      sourceReadme: 'README changelog',
      summaryRetry: 'Retry summary',
      settingsUnauthorized: 'This page needs an authenticated DSH session to use summaries.',
      settingsHostError: 'Serving summaries failed (HTTP {status}): {detail}',
      settingsNetworkError: 'Cannot reach the summary service: {reason}',
    }

    /** Human text for where the API key resolves from, so clear/status hints never assume DeepSeek. */
    function sourceLabel(t, source) {
      if (source === 'file') return t('sourceSavedKey')
      if (source === 'draft') return t('sourceDraftKey')
      if (source === 'project-env' || source === 'user-env') return t('sourceDotEnv')
      if (source === 'env') return t('sourceEnvironment')
      return t('sourceUnknown')
    }

    /* ----------------------------------------------------------------- styles */

    const css = {
      page: { display: 'flex', flexDirection: 'column', gap: '20px', padding: '8px 0 48px', color: 'var(--dsw-alias-label-primary)' },
      head: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
      title: { margin: 0, fontSize: '14px', fontWeight: 500, lineHeight: '22px' },
      intro: { margin: '4px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', lineHeight: '20px' },
      toolbar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
      status: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: '20px' },
      statusError: { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', lineHeight: '20px' },
      button: {
        height: '32px', padding: '0 14px', borderRadius: '8px', border: '0.5px solid var(--dsw-alias-border-l3)',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', cursor: 'pointer',
      },
      primary: {
        background: 'var(--dsw-alias-state-business-primary)', color: 'var(--dsw-alias-label-primary-foreground)',
        border: '0',
      },
      disabled: { opacity: '0.4', cursor: 'default' },
      checkbox: { width: '16px', height: '16px', margin: 0, flex: 'none', accentColor: 'var(--dsw-alias-state-business-primary)', cursor: 'pointer' },
      selectAll: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none', fontSize: '13px', lineHeight: '20px', cursor: 'pointer' },
      footer: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '4px' },
      cards: { display: 'flex', flexDirection: 'column', gap: '2px', margin: 0, padding: 0, listStyle: 'none' },
      card: {
        display: 'flex', alignItems: 'center', gap: '14px', padding: '12px 8px',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      },
      main: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 },
      name: { fontSize: '14px', fontWeight: 500, lineHeight: '20px', overflowWrap: 'anywhere' },
      meta: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere' },
      versions: { fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)', fontVariantNumeric: 'tabular-nums', fontSize: '13px' },
      end: { display: 'inline-flex', alignItems: 'center', gap: '8px', flex: 'none' },
      tag: {
        display: 'inline-flex', alignItems: 'center', height: '18px', padding: '0 7px', borderRadius: '999px',
        border: '0.5px solid var(--dsw-alias-border-l3)', fontSize: '10px', lineHeight: '1',
        color: 'var(--dsw-alias-label-secondary)',
      },
      tagInfo: { color: 'var(--dsw-alias-state-business-primary)', borderColor: 'currentColor' },
      tagOk: { color: 'var(--dsw-alias-state-success-primary)', borderColor: 'currentColor' },
      tagWarn: { color: 'var(--dsw-alias-state-warn-primary)', borderColor: 'currentColor' },
      tagError: { color: 'var(--dsw-alias-state-error-primary)', borderColor: 'currentColor' },
      note: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', lineHeight: '18px' },
      failure: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', margin: 0 },
      warn: { color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary))', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', margin: 0 },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', margin: 0 },
      summary: { margin: '4px 0 0', fontSize: '12.5px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      settingsPanel: {
        display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px 16px', borderRadius: 'var(--dsw-radius-lg)',
        border: '0.5px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-2)',
      },
      field: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      label: { fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)', minWidth: '72px' },
      input: {
        flex: '1 1 220px', minWidth: '160px', height: '30px', padding: '0 10px', boxSizing: 'border-box',
        borderRadius: '6px', border: '0.5px solid var(--dsw-alias-border-l3)', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)', fontSize: '13px',
      },
    }

    /* ------------------------------------------------------------------- view */

    /** One status tag with the tone of the row's state. */
    function Tag({ tone, children }) {
      const toneStyle = tone === 'info' ? css.tagInfo : tone === 'ok' ? css.tagOk : tone === 'warn' ? css.tagWarn : tone === 'error' ? css.tagError : undefined
      return h('span', { style: { ...css.tag, ...toneStyle } }, children)
    }

    /** One plugin row: what it is, which versions it moves between, how far its update got, and whether it is selected. */
    function Row({ row, t, onRetry, onRetrySummary, busy, selected, onToggle }) {
      const result = row.result
      const candidate = row.candidate
      const check = row.check || { state: 'pending' }
      let tag
      if (result && result.status === 'failed') tag = h(Tag, { tone: 'error' }, t('failed'))
      else if (result && result.status === 'failedKeep') tag = h(Tag, { tone: 'error' }, t('failedKeep'))
      else if (result && result.status === 'broken') tag = h(Tag, { tone: 'error' }, t('failedBroken'))
      else if (result && result.status === 'lost') tag = h(Tag, { tone: 'warn' }, t('lost'))
      else if (result && result.status === 'restart') tag = h(Tag, { tone: 'warn' }, t('restart'))
      else if (result && result.status === 'updated') tag = h(Tag, { tone: 'ok' }, t('updated'))
      else if (row.updating) tag = h(Tag, { tone: 'info' }, t('updating'))
      else if (check.state === 'failed') tag = h(Tag, { tone: 'warn' }, t('failedCheck'))
      else if (check.state === 'not-updatable') tag = h(Tag, { tone: 'neutral' }, t('notRegistry'))
      else if (candidate) tag = h(Tag, { tone: 'info' }, t('pending'))
      const versions = candidate
        ? h('span', { style: css.versions }, `${row.version ?? '?'} → ${candidate.version}`)
        : h('span', { style: css.versions }, row.version ?? '')
      const reason = result && (result.status === 'failed' || result.status === 'failedKeep' || result.status === 'broken' || result.status === 'lost')
        ? result.detail
        : check.state === 'failed' ? check.detail : undefined
      const builds = result && result.pendingBuilds
      const summary = row.summary
      return h('li', { style: css.card },
        h('div', { style: css.main },
          h('span', { style: css.name }, row.title || row.name),
          h('span', { style: css.meta }, row.title ? row.name : row.description || ''),
          versions,
          summary && summary.phase === 'loading' ? h('p', { style: css.meta }, t('summaryLoading')) : null,
          summary && summary.phase === 'ready'
            ? h('div', null,
              h('p', { style: css.summary }, summary.text),
              summary.source
                ? h('p', { style: css.meta }, t('summarySource', {
                  source: summary.source === 'github-release' ? t('sourceGithub') : t('sourceReadme'),
                }))
                : null,
            )
            : null,
          summary && summary.phase === 'failed'
            ? h('p', { style: css.meta },
              t('summaryFailed', { reason: summary.reason }),
              ' ',
              h('button', {
                type: 'button', style: { ...css.button, height: '22px', padding: '0 8px' }, disabled: busy,
                onClick: () => { if (onRetrySummary) onRetrySummary(row) },
              }, t('summaryRetry')),
            )
            : null,
          summary && summary.phase === 'none' ? h('p', { style: css.meta }, t('summaryNone')) : null,
          reason ? h('p', { style: css.failure }, reason) : null,
          check.state === 'not-updatable' ? h('p', { style: css.meta }, t('notRegistryDetail')) : null,
          result && result.status === 'failed' && result.restored ? h('p', { style: css.meta }, t('restored')) : null,
          result && result.status === 'lost' ? h('p', { style: css.warn }, t('lostDetail')) : null,
          builds && builds.length > 0
            ? h('p', { style: css.warn }, t('buildApproval', { names: builds.join(', ') }))
            : null,
          builds && builds.length > 0 ? h('p', { style: css.meta }, t('buildApprovalHint')) : null,
        ),
        h('span', { style: css.end },
          builds && builds.length > 0 && onRetry
            ? h('button', {
              type: 'button', style: { ...css.button, height: '26px', padding: '0 10px' }, disabled: busy,
              onClick: () => { onRetry(row, builds) },
            }, t('allowBuilds'))
            : null,
          tag,
          h('input', {
            type: 'checkbox',
            checked: Boolean(selected),
            disabled: Boolean(busy) || candidate === undefined,
            'aria-label': t('selectRow', { name: row.title || row.name }),
            style: { ...css.checkbox, ...(candidate === undefined ? css.disabled : {}) },
            onChange: event => { onToggle(row.name, event.target.checked) },
          }),
        ),
      )
    }

    /** The summary settings form: enable, endpoint, model, and an optional new API key. */
    function SettingsPanel({ t, draft, saving, testing, testResult, message, onChange, onSave, onCancel, onTest, onClearKey, config }) {
      const unavailable = Boolean(config && config.unavailable === true)
      const busy = saving || testing || unavailable
      const keyHint = config && config.hasKey
        ? t('settingsKeySet', { masked: config.keyMasked || t('settingsKeySaved') })
        : t('settingsKeyUnset')
      const field = (label, control) => h('div', { style: css.field },
        h('span', { style: css.label }, label), control)
      const inputStyle = unavailable ? { ...css.input, ...css.disabled } : css.input
      const dirty = Boolean(draft.enabled) !== Boolean(config && config.enabled)
        || String(draft.baseUrl ?? '') !== String(config && config.baseUrl || '')
        || String(draft.model ?? '') !== String(config && config.model || '')
        || String(draft.apiKey ?? '') !== ''
      return h('div', { style: css.settingsPanel, 'data-dsh-update-settings': '' },
        h('div', { style: css.field },
          h('span', { style: css.title }, t('settingsTitle')),
          h('span', { style: css.meta }, t('settingsIntro')),
        ),
        config && config.unavailable !== true
          ? h('p', { style: css.meta }, t('settingsSavedHint', {
            baseUrl: config.baseUrl || '-',
            model: config.model || '-',
            key: config.hasKey ? t('keyReadyWithSource', { source: sourceLabel(t, config.keySource) }) : t('keyMissing'),
          }))
          : null,
        config && config.warning === 'saved-base-url-rejected'
          ? h('p', { style: css.warn, role: 'alert' }, t('settingsBaseRejected'))
          : null,
        dirty ? h('p', { style: css.warn, role: 'status' }, t('settingsDirty')) : null,
        h('label', { style: css.selectAll },
          h('input', {
            type: 'checkbox', checked: Boolean(draft.enabled), 'aria-label': t('settingsEnabled'), style: { ...css.checkbox, ...(unavailable ? css.disabled : {}) },
            disabled: unavailable,
            onChange: event => { onChange({ enabled: event.target.checked }) },
          }),
          h('span', null, t('settingsEnabled')),
        ),
        field(t('settingsBaseUrl'),
          h('input', {
            type: 'text', value: draft.baseUrl ?? '', style: inputStyle, spellCheck: false,
            'aria-label': t('settingsBaseUrl'),
            onChange: event => { onChange({ baseUrl: event.target.value }) },
          })),
        field(t('settingsModel'),
          h('input', {
            type: 'text', value: draft.model ?? '', style: inputStyle, spellCheck: false,
            'aria-label': t('settingsModel'),
            onChange: event => { onChange({ model: event.target.value }) },
          })),
        field(t('settingsApiKey'),
          h('input', {
            type: 'password', value: draft.apiKey ?? '', style: inputStyle, placeholder: keyHint,
            autoComplete: 'new-password', 'aria-label': t('settingsApiKey'),
            onChange: event => { onChange({ apiKey: event.target.value }) },
          })),
        h('p', { style: css.meta }, t('settingsEmptyHint')),
        message ? h('p', { style: css.warn, role: 'status' }, message) : null,
        testResult
          ? h('p', { style: testResult.ok ? css.ok : css.warn, role: 'status' },
            testResult.ok
              ? t('settingsTestOk', { ms: testResult.latencyMs, reply: testResult.reply, source: sourceLabel(t, testResult.keySource) })
              : t('settingsTestFailed', { reason: testResult.message }))
          : null,
        h('div', { style: css.footer },
          config && config.hasKey === true
            ? h('button', {
              type: 'button', style: { ...css.button, height: '28px' }, disabled: busy,
              onClick: onClearKey,
            }, t('settingsClearKey'))
            : null,
          h('button', {
            type: 'button', style: { ...css.button, height: '28px' }, disabled: busy,
            onClick: onTest,
          }, testing ? t('settingsTesting') : t('settingsTest')),
          h('button', {
            type: 'button', style: { ...css.button, height: '28px' }, disabled: saving || testing,
            onClick: onCancel,
          }, t('settingsCancel')),
          h('button', {
            type: 'button', style: { ...css.button, ...css.primary, height: '28px' }, disabled: busy,
            onClick: onSave,
          }, t('settingsSave')),
        ),
      )
    }

    /** The tab page. */
    function UpdateTab(props) {
      const { store, actions } = props
      const t = typeof props.t === 'function' ? props.t : props.translate
      const state = useStore(store)
      React.useEffect(() => { actions.enter() }, [])

      const rows = state.rows
      const updatable = rows.filter(row => row.candidate)
      const selection = state.selection || {}
      const isSelected = row => selection[row.name] !== undefined ? selection[row.name] : Boolean(row.candidate)
      const selectedRows = updatable.filter(isSelected)
      const allSelected = updatable.length > 0 && selectedRows.length === updatable.length
      const someSelected = selectedRows.length > 0
      const allBox = React.useRef(null)
      React.useEffect(() => {
        if (allBox.current) allBox.current.indeterminate = someSelected && !allSelected
      }, [someSelected, allSelected])
      const failedChecks = rows.filter(row => row.check && row.check.state === 'failed')
      const skip = rows.filter(row => row.check && row.check.state === 'not-updatable')
      const busy = state.running
      const doneCount = rows.filter(row => row.result && (row.result.status === 'updated' || row.result.status === 'restart')).length
      const failCount = rows.filter(row => row.result && row.result.status !== 'updated' && row.result.status !== 'restart').length

      let summary = ''
      let summaryError = false
      if (state.error) { summary = t('errorLoad', { reason: state.error }); summaryError = true }
      else if (state.phase === 'loading') summary = t('loading')
      else if (state.phase === 'checking') summary = t('checking')
      else if (state.phase === 'unavailable') summary = t('noManagement')
      else if (busy) summary = t('progress', { current: busy.index, total: busy.total, name: busy.name })
      else if (state.phase === 'ready' && rows.length > 0) {
        if (updatable.length > 0) {
          summary = failedChecks.length > 0
            ? t('partial', { count: updatable.length, failed: failedChecks.length })
            : t('available', { count: updatable.length })
        } else if (failedChecks.length > 0) summary = t('partialNone', { failed: failedChecks.length })
        else summary = t('allLatest')
      }
      const checkedAt = state.checkedAt ? t('checkedAt', { time: new Date(state.checkedAt).toLocaleTimeString() }) : ''

      return h('section', { style: css.page, 'data-dsh-update-manager': '' },
        h('div', { style: css.head },
          h('div', null,
            h('p', { style: css.intro }, t('intro')),
          ),
          h('div', { style: css.toolbar },
            h('button', {
              type: 'button',
              style: { ...css.button, ...(Boolean(busy) || state.phase !== 'ready' ? css.disabled : {}) },
              disabled: Boolean(busy) || state.phase !== 'ready',
              onClick: () => { actions.refresh(true) },
            }, t('check')),
            h('button', {
              type: 'button',
              style: { ...css.button, ...css.primary, ...(Boolean(busy) || updatable.length === 0 ? css.disabled : {}) },
              disabled: Boolean(busy) || updatable.length === 0,
              onClick: () => { actions.updateAll(false) },
            }, t('updateAll')),
            h('button', {
              type: 'button', style: css.button,
              onClick: () => { actions.openSettings() },
            }, t('settings')),
          ),
        ),
        state.settings && state.settings.open
          ? h(SettingsPanel, {
            t,
            draft: state.settings.draft || {},
            saving: Boolean(state.settings.saving),
            testing: Boolean(state.settings.testing),
            testResult: state.settings.testResult,
            message: state.settings.message,
            config: state.config,
            onChange: patch => { actions.updateDraft(patch) },
            onSave: () => { actions.saveSettings() },
            onTest: () => { actions.testSettings() },
            onClearKey: () => { actions.clearKey() },
            onCancel: () => { actions.closeSettings() },
          })
          : null,
        h('p', {
          style: summaryError ? css.statusError : css.status,
          'data-dsh-update-summary': '', role: 'status', 'aria-live': 'polite',
        }, checkedAt && state.phase === 'ready' ? `${summary} · ${checkedAt}` : summary),
        state.phase === 'ready' && doneCount + failCount > 0
          ? h('p', { style: css.status }, [doneCount > 0 ? t('doneCount', { count: doneCount }) : '', failCount > 0 ? t('failCount', { count: failCount }) : ''].filter(Boolean).join(' · '))
          : null,
        rows.length === 0 && state.phase === 'ready'
          ? h('p', { style: css.status }, t('noPlugins'))
          : null,
        rows.length > 0
          ? h('ul', { style: css.cards }, rows.map(row => h(Row, {
            key: row.name, row, t, busy: Boolean(busy),
            selected: isSelected(row),
            onToggle: (name, checked) => { actions.toggle(name, checked) },
            onRetry: (target, builds) => { actions.retry(target, builds) },
            onRetrySummary: target => { actions.summaryRetry(target) },
          })))
          : null,
        rows.length > 0
          ? h('div', { style: css.footer },
            h('label', { style: css.selectAll },
              h('input', {
                ref: allBox,
                type: 'checkbox',
                checked: allSelected,
                disabled: updatable.length === 0 || Boolean(busy),
                style: { ...css.checkbox, ...(updatable.length === 0 || Boolean(busy) ? css.disabled : {}) },
                onChange: event => { actions.selectAll(event.target.checked) },
              }),
              h('span', null, t('selectAll')),
              h('span', { style: css.meta }, t('selectedCount', { selected: selectedRows.length, total: updatable.length })),
            ),
            h('button', {
              type: 'button',
              style: { ...css.button, ...css.primary, ...(Boolean(busy) || selectedRows.length === 0 ? css.disabled : {}) },
              disabled: Boolean(busy) || selectedRows.length === 0,
              onClick: () => { actions.updateAll(true) },
            }, t('updateSelected')),
          )
          : null,
        skip.length > 0 && state.phase === 'ready' ? h('p', { style: css.note }, t('skipNote', { count: skip.length })) : null,
        h('p', { style: css.note }, t('note')),
      )
    }

    /* ------------------------------------------------------------------ apply */

    /**
     * Contribute the Update tab to the Plugins page.
     * @param ctx - the browser plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-plugin-update-manager: dictionaries')
      const t = ctx.locale.bind(NS)
      const store = createStore({ phase: 'idle', error: undefined, rows: [], running: null, selection: {}, config: undefined, settings: { open: false } })
      const actions = createActions(ctx, store, t)
      ctx.effect(() => {
        const offs = [
          ctx.remote.$on('plugin-manager/update-state', progress => { actions.progress(progress) }),
          ctx.on('connection/reset', () => {
            store.set({ phase: 'idle', error: undefined, rows: [], running: null, selection: {}, settings: { open: false } })
            actions.reenter()
          }),
        ]
        return () => { for (const off of offs) off() }
      }, 'dsh-plugin-update-manager: host events')
      ctx.slots.inject('plugins.tab', () => ctx.slots.register({
        name: 'plugins.tab', id: 'updates', order: 10, label: () => t('tab'), locale: NS,
        inject: () => ({ store, actions, translate: t }),
      }, UpdateTab))
    }

    /** The operations the tab calls; each publishes the next state into the store. */
    function createActions(ctx, store, t) {
      let entered = false
      let generation = 0
      let summaryGeneration = 0
      let currentRequestId

      const patchRow = (name, patch) => {
        const next = store.get()
        store.set({ ...next, rows: next.rows.map(row => row.name === name ? { ...row, ...patch } : row) })
      }

      /** The localized title of a bundle, when its metadata carries one. */
      const titleOf = (meta) => {
        if (!meta || !meta.title) return undefined
        try {
          const text = ctx.locale.resolveText(meta.title)
          return typeof text === 'string' && text.length > 0 ? text : undefined
        } catch {
          return undefined
        }
      }

      /**
       * List bundles through the pluginManager Remote. 0.3.0 added an options argument its wire arity check counts,
       * while 0.2.x expects none; try the newer form first and fall back to the older one.
       */
      async function listBundlesCompat() {
        if (listBundlesTakesOptions === true) return await ctx.remote.pluginManager.listBundles({})
        if (listBundlesTakesOptions === false) return await ctx.remote.pluginManager.listBundles()
        try {
          const answer = await ctx.remote.pluginManager.listBundles({})
          listBundlesTakesOptions = true
          return answer
        } catch (error) {
          if (messageOf(error).includes('expected 0 argument')) {
            listBundlesTakesOptions = false
            return await ctx.remote.pluginManager.listBundles()
          }
          throw error
        }
      }

      /** Read the profile's bundles: the registry-installed ones to update, and the rest of the third-party list. */
      async function load() {
        store.set({ ...store.get(), phase: 'loading', error: undefined })
        let bundles
        try {
          const inventory = await ctx.remote.pluginInventory.list()
          if (inventory && inventory.ok && inventory.value && inventory.value.managementAvailable === false) {
            store.set({ ...store.get(), phase: 'unavailable', rows: [] })
            return
          }
          bundles = unwrap(await listBundlesCompat())
        } catch (error) {
          store.set({ ...store.get(), phase: 'error', error: messageOf(error) })
          return
        }
        const previous = store.get().rows
        const rows = (Array.isArray(bundles) ? bundles : [])
          .filter(bundle => bundle.installed && !bundle.official && bundle.availability !== 'missing' && bundle.name !== SELF)
          .map(bundle => {
            const old = previous.find(row => row.name === bundle.name)
            return {
              name: bundle.name,
              title: titleOf(bundle.meta),
              description: bundle.description ?? '',
              version: bundle.version,
              candidate: undefined,
              check: { state: 'pending' },
              updating: false,
              summary: undefined,
              result: old ? old.result : undefined,
            }
          })
        store.set({ ...store.get(), phase: 'ready', rows })
      }

      /**
       * Ask the Host for newer versions of every row, `CHECK_CONCURRENCY` at a time. A bundle installed from a local
       * directory, Git, or an archive answers `not-updatable`; a registry that cannot be reached is a failed check,
       * not "up to date".
       */
      async function check(force = false) {
        const run = ++generation
        summaryGeneration += 1
        store.set({ ...store.get(), phase: 'checking', checkedAt: undefined, rows: store.get().rows.map(row => ({ ...row, summary: undefined, candidate: undefined })) })
        const rows = store.get().rows.slice()
        let cursor = 0
        const checkOne = async (row) => {
          try {
            const cached = force ? undefined : versionCache.get(row.name)
            let answer
            if (cached !== undefined && cached.at + VERSION_CACHE_TTL_MS > Date.now()) {
              answer = cached.answer
            } else {
              answer = await ctx.remote.pluginManager.listVersions(row.name, {})
              if (run === generation && answer && answer.ok) versionCache.set(row.name, { answer, at: Date.now() })
            }
            if (run !== generation) return
            if (!answer || !answer.ok) {
              patchRow(row.name, {
                list: undefined, candidate: undefined,
                check: { state: 'failed', detail: messageOf(answer && answer.error) },
              })
              return
            }
            const list = answer.value
            if (!list || list.status === 'refused') {
              if (list && list.problem === 'not-updatable') {
                patchRow(row.name, { list: undefined, candidate: undefined, check: { state: 'not-updatable' } })
              } else {
                patchRow(row.name, {
                  list: undefined, candidate: undefined,
                  check: { state: 'failed', detail: list && list.reason ? String(list.reason) : refusalText(list, t) },
                })
              }
              return
            }
            patchRow(row.name, { list, candidate: updateCandidate(list), check: { state: 'ok' } })
          } catch (error) {
            if (run !== generation) return
            patchRow(row.name, { list: undefined, candidate: undefined, check: { state: 'failed', detail: messageOf(error) } })
          }
        }
        const worker = async () => {
          while (cursor < rows.length) {
            if (run !== generation) return
            await checkOne(rows[cursor++])
          }
        }
        await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, rows.length) }, worker))
        if (run === generation) {
          store.set({ ...store.get(), phase: 'ready', checkedAt: Date.now() })
          runSummaries().catch(() => {})
        }
      }

      /**
       * Update the rows that have a candidate, one after another, then read the profile again.
       * @param onlySelected - update just the checked rows; false updates every updatable row.
       */
      async function updateAll(onlySelected) {
        if (store.get().running) return
        const state = store.get()
        const selection = state.selection || {}
        const targets = state.rows.filter(row => row.candidate && (!onlySelected || (selection[row.name] !== undefined ? selection[row.name] : true)))
        if (targets.length === 0) return
        store.set({ ...store.get(), running: { name: targets[0].name, index: 1, total: targets.length } })
        for (const [index, row] of targets.entries()) {
          if (index > 0) store.set({ ...store.get(), running: { name: row.name, index: index + 1, total: targets.length } })
          patchRow(row.name, { updating: true })
          const result = await runUpdate(row, row.candidate.version)
          patchRow(row.name, { updating: false, result })
          versionCache.delete(row.name)
        }
        store.set({ ...store.get(), running: null })
        await refresh()
      }

      /**
       * Update one package and read the outcome into a result record. The Host reports which step failed, so the row can
       * say whether the previous version still runs or the plugin is left uninstalled.
       */
      async function runUpdate(row, version, approvedBuilds) {
        const id = requestId()
        currentRequestId = id
        const options = { requestId: id }
        if (row.list && row.list.status === 'listed' && row.list.registry !== undefined) options.registry = row.list.registry
        if (approvedBuilds && approvedBuilds.length > 0) options.approvedBuilds = [...approvedBuilds]
        try {
          const outcome = unwrap(await ctx.remote.pluginManager.updateBundle(row.name, version, options))
          const change = outcome && outcome.result
          if (!change) return { status: 'updated' }
          const restore = outcome.restore
          const restoreFailed = Boolean(restore && (restore.application === 'failed' || restore.application === 'cancelled'))
          const restoreDone = Boolean(restore && (restore.application === 'applied' || restore.application === 'restart-required'))
          if (change.application === 'failed' || change.application === 'cancelled') {
            const detail = change.error && change.error.message ? change.error.message : t('unknown')
            if (outcome.step === 'check') return { status: 'failed', detail }
            if (outcome.step === 'remove') return { status: 'failedKeep', detail }
            if (restoreFailed) return { status: 'broken', detail }
            if (restoreDone) return { status: 'failed', detail, restored: true, pendingBuilds: change.pendingBuilds }
            return { status: 'failedKeep', detail }
          }
          if (change.application === 'restart-required') return { status: 'restart' }
          return { status: 'updated' }
        } catch (error) {
          return { status: 'lost', detail: messageOf(error) }
        } finally {
          currentRequestId = undefined
        }
      }

      /** Retry one failed update with the build scripts the person allowed, then read the profile again. */
      async function retry(row, builds) {
        if (store.get().running) return
        const target = row.candidate
        if (!target) return
        store.set({ ...store.get(), running: { name: row.name, index: 1, total: 1 } })
        const result = await runUpdate(row, target.version, builds)
        patchRow(row.name, { result, updating: false })
        versionCache.delete(row.name)
        store.set({ ...store.get(), running: null })
        await refresh()
      }

      /** Follow the Host's update steps for the package that runs now. */
      function progress(progress) {
        if (!currentRequestId || progress.requestId !== currentRequestId) return
        const running = store.get().running
        if (!running) return
        patchRow(running.name, { step: progress.step })
      }

      /** Select or clear one row; the choice overrides the default that every updatable row starts selected. */
      function toggle(name, checked) {
        const next = store.get()
        store.set({ ...next, selection: { ...(next.selection || {}), [name]: checked } })
      }

      /** Select or clear every row that can be updated. */
      function selectAll(checked) {
        const next = store.get()
        const selection = { ...(next.selection || {}) }
        for (const row of next.rows) if (row.candidate) selection[row.name] = checked
        store.set({ ...next, selection })
      }

      /** Read the summary settings from the Host; a missing route leaves summaries unavailable. */
      async function loadConfig() {
        try {
          const response = await hostFetch(CONFIG_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
            signal: AbortSignal.timeout(15000),
          })
          const payload = await response.json().catch(() => undefined)
          if (response.ok && payload && payload.ok === true) {
            store.set({ ...store.get(), config: payload })
            return payload
          }
          if (response.status === 401 || response.status === 403) {
            store.set({ ...store.get(), config: { unavailable: true, code: 'unauthorized' } })
            return undefined
          }
          const detail = await response.text().catch(() => '')
          store.set({
            ...store.get(),
            config: { unavailable: true, code: 'http', status: response.status, detail: detail.slice(0, 160) },
          })
          return undefined
        } catch (error) {
          // The Host route may be absent outside the Web composition; the settings form explains it.
          store.set({ ...store.get(), config: { unavailable: true, code: 'network', detail: messageOf(error) } })
          return undefined
        }
      }

      /** Open the settings form, prefilled from the Host's current settings. */
      async function openSettings() {
        let config = store.get().config
        if (!config || config.unavailable === true) config = await loadConfig()
        const unavailable = !config || config.unavailable === true
        const draft = unavailable
          ? { enabled: false, baseUrl: '', model: '', apiKey: '' }
          : { enabled: config.enabled === true, baseUrl: config.baseUrl ?? '', model: config.model ?? '', apiKey: '' }
        store.set({
          ...store.get(),
          settings: {
            open: true, draft, saving: false,
            message: unavailable
              ? config && config.code === 'unauthorized'
                ? t('settingsUnauthorized')
                : config && config.code === 'http'
                  ? t('settingsHostError', { status: config.status, detail: config.detail || '-' })
                  : config && config.code === 'network'
                    ? t('settingsNetworkError', { reason: config.detail })
                    : t('settingsUnavailable')
              : undefined,
          },
        })
      }

      /** Close the settings form without saving. */
      function closeSettings() {
        store.set({ ...store.get(), settings: { open: false } })
      }

      /** Merge one field into the open settings draft. */
      function updateDraft(patch) {
        const settings = store.get().settings
        store.set({
          ...store.get(),
          settings: { ...settings, message: undefined, draft: { ...(settings.draft || {}), ...patch } },
        })
      }

      /** Save the settings draft to the Host, then summarize the rows it now covers. */
      async function saveSettings() {
        const settings = store.get().settings
        if (!settings || !settings.open || settings.saving || settings.testing) return
        if (store.get().config && store.get().config.unavailable === true) return
        store.set({ ...store.get(), settings: { ...settings, saving: true, message: undefined } })
        try {
          const response = await hostFetch(CONFIG_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(settings.draft || {}),
            signal: AbortSignal.timeout(20000),
          })
          const payload = await response.json().catch(() => undefined)
          if (!response.ok || !payload || payload.ok !== true) {
            throw new Error(payload && payload.message ? payload.message : `HTTP ${response.status}`)
          }
          store.set({
            ...store.get(),
            config: payload,
            settings: { open: false },
            rows: store.get().rows.map(row => row.candidate ? { ...row, summary: undefined } : row),
          })
          await runSummaries()
        } catch (error) {
          const current = store.get().settings
          store.set({
            ...store.get(),
            settings: { ...current, saving: false, message: t('settingsFailed', { reason: messageOf(error) }) },
          })
        }
      }

      /** Remove the stored API key through the Host, then refresh the panel's key state. */
      async function clearKey() {
        const settings = store.get().settings
        if (!settings || !settings.open || settings.saving || settings.testing) return
        if (store.get().config && store.get().config.unavailable === true) return
        store.set({ ...store.get(), settings: { ...settings, saving: true, message: undefined, testResult: undefined } })
        try {
          const response = await hostFetch(CONFIG_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ clearKey: true }),
            signal: AbortSignal.timeout(20000),
          })
          const payload = await response.json().catch(() => undefined)
          if (!response.ok || !payload || payload.ok !== true) {
            throw new Error(payload && payload.message ? payload.message : `HTTP ${response.status}`)
          }
          const current = store.get().settings
          store.set({
            ...store.get(),
            config: payload,
            settings: {
              ...current,
              saving: false,
              draft: { ...(current.draft || {}), apiKey: '' },
              testResult: undefined,
              message: payload.cleared === true
                ? (payload.hasKey === true
                  ? t('settingsKeyClearedEnv', { source: sourceLabel(t, payload.keySource) })
                  : t('settingsKeyCleared'))
                : t('settingsNoOwnKey', { source: sourceLabel(t, payload.keySource) }),
            },
          })
        } catch (error) {
          store.set({
            ...store.get(),
            settings: { ...store.get().settings, saving: false, message: t('settingsFailed', { reason: messageOf(error) }) },
          })
        }
      }

      /** Test the settings the form is showing against the Host route, without saving them. */
      async function testSettings() {
        const settings = store.get().settings
        if (!settings || !settings.open || settings.testing || settings.saving) return
        if (store.get().config && store.get().config.unavailable === true) return
        store.set({ ...store.get(), settings: { ...settings, testing: true, testResult: undefined } })
        let result
        try {
          const response = await hostFetch(TEST_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(settings.draft || {}),
            signal: AbortSignal.timeout(45000),
          })
          const payload = await response.json().catch(() => undefined)
          result = payload && payload.ok === true
            ? { ok: true, latencyMs: payload.latencyMs, reply: payload.reply, model: payload.model, keySource: payload.keySource }
            : { ok: false, message: (payload && payload.message) || `HTTP ${response.status}` }
        } catch (error) {
          result = { ok: false, message: messageOf(error) }
        }
        const current = store.get().settings
        store.set({ ...store.get(), settings: { ...current, testing: false, testResult: result } })
      }

      /** Request summaries for every updatable row, two at a time, unless the feature is off. */
      async function runSummaries() {
        const run = ++summaryGeneration
        const config = store.get().config
        if (!config || config.unavailable === true || config.enabled !== true) return
        const rows = store.get().rows.filter(row => row.candidate && row.summary === undefined)
        for (let index = 0; index < rows.length; index += 2) {
          if (run !== summaryGeneration) return
          await Promise.all(rows.slice(index, index + 2).map(row => summarizeRow(row, run)))
        }
      }

      /** Ask the Host for one release summary and publish it on the row. */
      async function summarizeRow(row, run) {
        const from = row.version
        const to = row.candidate && row.candidate.version
        if (from === undefined || to === undefined) return
        if (run !== summaryGeneration) return
        patchRow(row.name, { summary: { phase: 'loading' } })
        try {
          const response = await hostFetch(SUMMARY_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: row.name, from, to }),
            signal: AbortSignal.timeout(120000),
          })
          const payload = await response.json().catch(() => undefined)
          const current = store.get().rows.find(item => item.name === row.name)
          if (run !== summaryGeneration || !current || !current.candidate || current.candidate.version !== to) return
          if (payload && payload.ok === true && typeof payload.summary === 'string') {
            patchRow(row.name, { summary: { phase: 'ready', text: payload.summary, source: payload.source } })
          } else if (payload && payload.code === 'no-notes') {
            patchRow(row.name, { summary: { phase: 'none' } })
          } else if (payload && payload.code === 'disabled') {
            patchRow(row.name, { summary: undefined })
          } else {
            patchRow(row.name, {
              summary: { phase: 'failed', reason: (payload && payload.message) || `HTTP ${response.status}` },
            })
          }
        } catch (error) {
          if (run !== summaryGeneration) return
          patchRow(row.name, { summary: { phase: 'failed', reason: messageOf(error) } })
        }
      }

      /** Regenerate one row's summary after a failure, keeping the row's other state. */
      async function summaryRetry(row) {
        const config = store.get().config
        if (!config || config.unavailable === true || config.enabled !== true) {
          await openSettings()
          return
        }
        const run = ++summaryGeneration
        patchRow(row.name, { summary: undefined })
        await summarizeRow(row, run)
      }

      /** The tab's first render reads the list and checks it once. */
      function enter() {
        if (entered) return
        entered = true
        // The list must not wait for the summary settings; when the settings arrive, a finished check gets its summaries.
        refresh().catch(() => {})
        loadConfig().then(() => { runSummaries().catch(() => {}) }).catch(() => {})
      }

      /** Read the profile list, then ask every registry row for newer versions; `force` bypasses the short cache. */
      async function refresh(force = false) {
        await load()
        if (store.get().phase === 'ready') await check(force)
      }

      /** Start over after a connection reset, whose store was cleared. */
      function reenter() {
        entered = false
      }

      return { enter, reenter, refresh, check, updateAll, retry, progress, toggle, selectAll, openSettings, closeSettings, updateDraft, saveSettings, loadConfig, summaryRetry, testSettings, clearKey }
    }

    /** The message of a thrown value. */
    function messageOf(error) {
      if (error && typeof error.message === 'string' && error.message.length > 0) return error.message
      return String(error)
    }

    return { inject: ['slots', 'locale', 'remote', 'remote.pluginManager', 'remote.pluginInventory'], apply }
  },
})
