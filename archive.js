/**
 * Plugin export/import archive helpers.
 *
 * An archive is a gzip-compressed tar with one `manifest.json` at the root and every selected plugin's installed
 * package files under `plugins/<index>/`. The manifest carries what code alone cannot: the bundle's installable
 * source spec, its version, and the profile-layer configuration of the rows the bundle declares.
 *
 * This module is pure apart from reading package manifests through the caller; the Host routes in index.js do the
 * file-system work. The tar reader accepts only the regular files and directories this writer emits, which keeps a
 * crafted archive from smuggling links, device nodes, or paths outside the package directory.
 */

import { gunzipSync } from 'node:zlib'

/** Identifies this archive format and its schema version. */
export const ARCHIVE_FORMAT = 'dsh-plugin-bundle'
export const ARCHIVE_VERSION = 1
export const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_PLUGINS = 100
const MAX_ROWS_PER_PLUGIN = 200
const TAR_BLOCK = 512

/** Whether a string is a plausible npm package name (scoped or plain). */
export function isPackageName(value) {
  return typeof value === 'string' && /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(value) && value.length <= 214
}

/** Whether a string looks like a version. */
export function isVersion(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(value)
}

/**
 * Restrict an install source recorded in a manifest to two reproducible forms: the plugin's own registry spec at the
 * exact version (`name@version`) or a Git spec pinned to a full 40-character commit. The returned value is safe to
 * install from; anything else (local paths, tarball URLs, moving Git refs, aliases) returns undefined so the import
 * uses the bundled package files instead of fetching different content for the same name and version.
 */
export function trustedInstallSource(name, version, source) {
  if (typeof source !== 'string') return undefined
  const value = source.trim()
  if (value === '' || value.length > 2048 || /[\u0000-\u001f\u007f\s]/u.test(value)) return undefined
  if (value.startsWith(`${name}@`) && value.slice(name.length + 1) === version) return value
  const hash = value.lastIndexOf('#')
  if (hash <= 0) return undefined
  const before = value.slice(0, hash)
  const fragment = value.slice(hash + 1)
  const parts = fragment.split('&')
  if (parts.filter(part => !part.startsWith('path:')).length !== 1) return undefined
  const pathParts = parts.filter(part => part.startsWith('path:'))
  if (pathParts.length > 1) return undefined
  if (pathParts.length === 1) {
    const subpath = pathParts[0].slice('path:'.length).replace(/\/+$/u, '')
    if (subpath === '' || /[\u0000-\u001f\u007f\\]/u.test(subpath) || subpath.startsWith('/') || /^[A-Za-z]:/u.test(subpath)) return undefined
    if (subpath.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  }
  const commit = parts.find(part => !part.startsWith('path:'))
  if (!commit || !/^[0-9a-f]{40}$/iu.test(commit)) return undefined
  if (/^(?:github|gitlab|bitbucket|gist):[^\s]+$/iu.test(before)) return value
  const gitPlus = /^git\+https:\/\//iu.test(before)
  if (!gitPlus && !/^https:\/\//iu.test(before)) return undefined
  let url
  try {
    url = new URL(before.replace(/^git\+/iu, ''))
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length === 0 || /\.(?:tgz|tar\.gz)$/iu.test(url.pathname)) return undefined
  if (!gitPlus && segments.length < 2) return undefined
  return value
}

/**
 * The source spec to record in an export. Besides the two reproducible forms, a profile dependency written as the
 * bundle's own registry range or tag is normalized to `name@installed-version`, so it stays installable from the
 * registry on import instead of silently dropping to the bundled copy. Every other form returns undefined.
 */
export function exportableInstallSource(name, version, source) {
  const trusted = trustedInstallSource(name, version, source)
  if (trusted !== undefined) return trusted
  if (typeof source !== 'string') return undefined
  const recorded = source.trim()
  const prefix = `${name}@`
  if (!recorded.startsWith(prefix) || recorded.length > 2048) return undefined
  const range = recorded.slice(prefix.length)
  if (range === '' || !/^[0-9A-Za-z.^~<>=*+\-\s|]+$/u.test(range)) return undefined
  return `${name}@${version}`
}

/** Whether a value is a plain object (not an array, null, or class instance). */
export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether a value survives a JSON round trip unchanged: plain objects and arrays of strings, finite numbers, booleans,
 * and null. Functions, undefined, bigints, symbols, class instances, non-finite numbers, and cycles are refused.
 */
export function isJsonValue(value, seen = new Set()) {
  if (value === null) return true
  const type = typeof value
  if (type === 'string' || type === 'boolean') return true
  if (type === 'number') return Number.isFinite(value)
  if (type !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  let ok = true
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isJsonValue(item, seen)) { ok = false; break }
    }
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || !isJsonValue(value[key], seen)) { ok = false; break }
    }
  } else {
    ok = false
  }
  seen.delete(value)
  return ok
}

/** A detached JSON-only copy, for values that {@link isJsonValue} accepted. */
function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

/* -------------------------------------------------------------------- tar */

function utf8Length(text) {
  return Buffer.byteLength(text, 'utf8')
}

/** The first `maxBytes` bytes of a UTF-8 string, without cutting a code point (tar headers use it only as a stub). */
function truncateUtf8(text, maxBytes) {
  if (utf8Length(text) <= maxBytes) return text
  let end = Math.min(text.length, maxBytes)
  while (end > 0 && utf8Length(text.slice(0, end)) > maxBytes) end -= 1
  return text.slice(0, end)
}

function writeText(buffer, offset, length, text) {
  const bytes = Buffer.from(truncateUtf8(text, length), 'utf8')
  bytes.copy(buffer, offset)
}

function writeOctal(buffer, offset, length, value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('tar field is not a non-negative integer')
  const digits = value.toString(8)
  if (digits.length > length - 1) throw new Error('tar field is too large')
  buffer.write(digits.padStart(length - 1, '0'), offset, length - 1, 'ascii')
  buffer[offset + length - 1] = 0
}

/** One ustar header block. */
function tarHeader(fields) {
  const { name, prefix = '', size = 0, mode = 0o644, mtime = 0, type = '0' } = fields
  const header = Buffer.alloc(TAR_BLOCK)
  writeText(header, 0, 100, name)
  writeOctal(header, 100, 8, mode & 0o7777)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, Math.max(0, Math.floor(mtime)))
  header.fill(0x20, 148, 156)
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  writeText(header, 265, 32, 'root')
  writeText(header, 297, 32, 'root')
  writeOctal(header, 329, 8, 0)
  writeOctal(header, 337, 8, 0)
  writeText(header, 345, 155, prefix)
  let sum = 0
  for (let index = 0; index < TAR_BLOCK; index += 1) sum += header[index]
  header.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii')
  header[154] = 0
  header[155] = 0x20
  return header
}

/** Split a path across ustar's name and prefix fields when it fits, or return undefined when PAX is required. */
function splitTarPath(path) {
  if (utf8Length(path) <= 100) return { name: path, prefix: '' }
  let slash = path.lastIndexOf('/')
  while (slash > 0) {
    const prefix = path.slice(0, slash)
    const name = path.slice(slash + 1)
    if (name !== '' && utf8Length(name) <= 100 && utf8Length(prefix) <= 155) return { name, prefix }
    slash = path.lastIndexOf('/', slash - 1)
  }
  return undefined
}

/** One length-prefixed PAX record (`<length> <key>=<value>\n`, length counted in bytes). */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`
  const bodyBytes = utf8Length(body)
  let digits = 1
  let length = bodyBytes + digits
  while (String(length).length !== digits) {
    digits = String(length).length
    length = bodyBytes + digits
  }
  return `${length}${body}`
}

/** Padding that rounds a byte count up to a tar block. */
function tarPadding(size) {
  return (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK
}

/**
 * Header blocks for one regular file entry, including a PAX extended header when the path does not fit ustar's
 * fields. The caller writes the file bytes and then {@link tarEntryPadding} trailing zero bytes.
 * @param path - archive path with `/` separators.
 * @param size - file size in bytes.
 * @param options - file mode and modification time.
 * @returns complete 512-byte blocks ready to stream before the file bytes.
 */
export function tarEntryChunks(path, size, options = {}) {
  const { mode = 0o644, mtime = 0 } = options
  const chunks = []
  let fields = splitTarPath(path)
  if (fields === undefined) {
    const pax = Buffer.from(paxRecord('path', path), 'utf8')
    chunks.push(tarHeader({ name: 'PaxHeaders.0/entry', type: 'x', size: pax.length, mode: 0o644, mtime }))
    chunks.push(pax, Buffer.alloc(tarPadding(pax.length)))
    fields = { name: truncateUtf8(path, 100), prefix: '' }
  }
  chunks.push(tarHeader({ name: fields.name, prefix: fields.prefix, size, mode, mtime, type: '0' }))
  return chunks
}

/** Zero bytes that pad a file's data to the next tar block. */
export function tarEntryPadding(size) {
  return Buffer.alloc(tarPadding(size))
}

/** The two empty blocks that end a tar stream. */
export function tarEndMarker() {
  return Buffer.alloc(TAR_BLOCK * 2)
}

function isZeroBlock(buffer) {
  for (let index = 0; index < buffer.length; index += 1) if (buffer[index] !== 0) return false
  return true
}

function readText(buffer, offset, length) {
  let end = offset
  const limit = offset + length
  while (end < limit && buffer[end] !== 0) end += 1
  return buffer.subarray(offset, end).toString('utf8')
}

function readOctal(buffer, offset, length) {
  const text = buffer.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/u, '').trim()
  if (!/^[0-7]+$/u.test(text)) throw new Error('tar header has a malformed numeric field')
  const value = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value)) throw new Error('tar header number is too large')
  return value
}

function verifyChecksum(header) {
  const storedText = readText(header, 148, 8).trim()
  if (!/^[0-7]+$/u.test(storedText)) throw new Error('tar header has no checksum')
  let sum = 0
  for (let index = 0; index < TAR_BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : header[index]
  if (sum !== Number.parseInt(storedText, 8)) throw new Error('tar header checksum does not match')
}

function parsePax(buffer) {
  const fields = {}
  let offset = 0
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset)
    if (space === -1 || space - offset > 9) throw new Error('tar PAX record has no length')
    const length = Number.parseInt(buffer.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= space - offset || offset + length > buffer.length) {
      throw new Error('tar PAX record has an invalid length')
    }
    const record = buffer.subarray(space + 1, offset + length)
    if (record[record.length - 1] !== 0x0a) throw new Error('tar PAX record does not end with a newline')
    const text = record.subarray(0, -1).toString('utf8')
    const equals = text.indexOf('=')
    if (equals <= 0) throw new Error('tar PAX record has no key')
    const key = text.slice(0, equals)
    if (key === 'path') fields.path = text.slice(equals + 1)
    else if (key === 'size') fields.size = Number(text.slice(equals + 1))
    offset += length
  }
  return fields
}

/**
 * Read regular files and directories from a tar buffer. Metadata blocks (PAX path headers and GNU long names) are
 * honoured; symlinks, hard links, device nodes, and unknown entry types are refused.
 * @param buffer - uncompressed tar bytes.
 * @param limits - optional entry and byte caps.
 * @returns entries with `path`, `mode`, `mtime`, and a `data` slice for regular files.
 */
export function parseTar(buffer, limits = {}) {
  const maxEntries = limits.maxEntries ?? 100000
  const maxTotalBytes = limits.maxTotalBytes ?? Number.POSITIVE_INFINITY
  if (!Buffer.isBuffer(buffer)) throw new Error('tar data is not a buffer')
  const entries = []
  let headers = 0
  let total = 0
  let offset = 0
  let pendingPath
  let pendingSize
  while (offset + TAR_BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + TAR_BLOCK)
    if (isZeroBlock(header)) {
      offset += TAR_BLOCK
      while (offset < buffer.length && buffer[offset] === 0) offset += 1
      if (offset !== buffer.length) throw new Error('tar has data after its end marker')
      return entries
    }
    verifyChecksum(header)
    headers += 1
    if (headers > maxEntries * 2 + 16) throw new Error('tar has too many entries')
    if (readText(header, 257, 6) !== 'ustar') throw new Error('tar entry is not in ustar format')
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const name = readText(header, 0, 100)
    const prefix = readText(header, 345, 155)
    const mode = readOctal(header, 100, 8)
    const mtime = readOctal(header, 136, 12)
    const headerSize = readOctal(header, 124, 12)
    const dataStart = offset + TAR_BLOCK
    const dataEnd = dataStart + headerSize
    if (dataEnd > buffer.length) throw new Error('tar entry data is truncated')
    const next = dataStart + Math.ceil(headerSize / TAR_BLOCK) * TAR_BLOCK
    if (next > buffer.length) throw new Error('tar entry padding is truncated')
    if (type === 'x') {
      const fields = parsePax(buffer.subarray(dataStart, dataEnd))
      if (fields.path !== undefined) pendingPath = fields.path
      if (fields.size !== undefined) {
        if (!Number.isSafeInteger(fields.size) || fields.size < 0) throw new Error('tar PAX size is invalid')
        pendingSize = fields.size
      }
      offset = next
      continue
    }
    if (type === 'L') {
      pendingPath = buffer.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/u, '')
      offset = next
      continue
    }
    if (type === '5') {
      pendingPath = undefined
      pendingSize = undefined
      offset = next
      continue
    }
    if (type !== '0') throw new Error('tar entry type is not a regular file or directory')
    const size = pendingSize ?? headerSize
    if (size !== headerSize) throw new Error('tar PAX size differs from the entry header')
    const path = pendingPath ?? (prefix === '' ? name : `${prefix}/${name}`)
    pendingPath = undefined
    pendingSize = undefined
    if (path === '') throw new Error('tar entry has no path')
    total += size
    if (total > maxTotalBytes) throw new Error('tar content is too large')
    if (entries.length + 1 > maxEntries) throw new Error('tar has too many entries')
    entries.push({ path, mode, mtime, data: buffer.subarray(dataStart, dataEnd) })
    offset = next
  }
  throw new Error('tar archive has no end marker')
}

/* ---------------------------------------------------------------- manifest */

/** Whether a module-name string may appear in an import manifest. */
function isModuleName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 300
    && !/[\u0000-\u0020\u007f]/u.test(value)
}

/** Whether a row id may appear in an import manifest. */
function isRowId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_$.:-]{1,200}$/u.test(value)
}

function object(value) {
  return isPlainObject(value) ? value : undefined
}

/**
 * Validate and detach a list of row configurations. The same check serves the manifest and the Host route that
 * restores configuration after an installation.
 * @returns `{ rows }` when valid, `{ error }` with a user-facing message otherwise.
 */
export function validateRowConfigs(rawRows) {
  if (!Array.isArray(rawRows) || rawRows.length > MAX_ROWS_PER_PLUGIN) {
    return { error: '配置记录过多或格式不正确' }
  }
  const rowIds = new Set()
  const rows = []
  for (const row of rawRows) {
    const value = object(row)
    if (value === undefined || !isRowId(value.id) || !isModuleName(value.name) || !isPlainObject(value.config)) {
      return { error: '配置记录不合法' }
    }
    const key = `${value.id}\u0000${value.name}`
    if (rowIds.has(key)) return { error: '配置记录有重复行' }
    rowIds.add(key)
    if (!isJsonValue(value.config)) return { error: `配置 ${value.id} 含有非 JSON 值` }
    rows.push({ id: value.id, name: value.name, config: cloneJson(value.config) })
  }
  return { rows }
}

/**
 * Validate and detach the archive manifest. Unknown extra fields are ignored; every field that later drives an
 * install or a configuration write is type-checked here.
 * @returns `{ manifest }` when valid, `{ error }` with a user-facing message otherwise.
 */
export function validateArchiveManifest(raw) {
  const manifest = object(raw)
  if (manifest === undefined) return { error: '归档清单格式不正确' }
  if (manifest.format !== ARCHIVE_FORMAT) return { error: '不是本插件导出的归档格式' }
  if (manifest.formatVersion !== ARCHIVE_VERSION) return { error: '归档格式版本不受支持' }
  if (!Array.isArray(manifest.plugins) || manifest.plugins.length === 0) return { error: '归档中没有插件' }
  if (manifest.plugins.length > MAX_PLUGINS) return { error: '归档中的插件数量过多' }
  const seen = new Set()
  const plugins = []
  for (const item of manifest.plugins) {
    const plugin = object(item)
    if (plugin === undefined) return { error: '归档中的插件记录格式不正确' }
    if (!isPackageName(plugin.name)) return { error: '归档中的插件名称不合法' }
    if (seen.has(plugin.name)) return { error: `归档中重复出现插件 ${plugin.name}` }
    seen.add(plugin.name)
    if (!isVersion(plugin.version)) return { error: `插件 ${plugin.name} 的版本号不合法` }
    if (plugin.source !== undefined && (typeof plugin.source !== 'string' || plugin.source.length === 0 || plugin.source.length > 2048 || /[\u0000-\u001f\u007f]/u.test(plugin.source))) {
      return { error: `插件 ${plugin.name} 的来源不合法` }
    }
    if (plugin.enabled !== undefined && typeof plugin.enabled !== 'boolean') {
      return { error: `插件 ${plugin.name} 的启用状态不合法` }
    }
    const checkedRows = validateRowConfigs(plugin.rows)
    if (checkedRows.error !== undefined) return { error: `插件 ${plugin.name}：${checkedRows.error}` }
    plugins.push({
      name: plugin.name,
      version: plugin.version,
      source: plugin.source === undefined ? undefined : trustedInstallSource(plugin.name, plugin.version, plugin.source),
      enabled: plugin.enabled !== false,
      rows: checkedRows.rows,
    })
  }
  return { manifest: { format: ARCHIVE_FORMAT, formatVersion: ARCHIVE_VERSION, plugins } }
}

/** Validate the components of a tar path and return its segments. */
export function archivePathSegments(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 4096) throw new Error('归档条目路径不合法')
  if (/[\u0000-\u001f\u007f\\]/u.test(path)) throw new Error('归档条目路径包含不支持的字符')
  if (path.startsWith('/')) throw new Error('归档条目路径不能是绝对路径')
  if (/^[A-Za-z]:/u.test(path)) throw new Error('归档条目路径不能带盘符')
  const segments = path.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') throw new Error('归档条目路径含有不安全的片段')
  }
  return segments
}

/**
 * Read the row configuration worth exporting: only rows the bundle itself declares, and only the profile-layer
 * override (an empty override means the bundle's inherited default and needs no restore).
 * @param bundle - the `BundleInfo` record from the Host's plugin manager.
 * @param configuration - the `configEditor.configuration()` result.
 * @returns detached `{ id, name, config }` rows.
 */
export function rowsForBundle(bundle, configuration) {
  const bundleRows = Array.isArray(bundle.rows) ? bundle.rows : []
  const rows = []
  for (const item of configuration) {
    const entry = item && item.entry
    const options = entry && entry.options
    if (!options || typeof options.id !== 'string' || typeof options.name !== 'string') continue
    const owned = bundleRows.some(row => row && row.rowId === options.id
      && (row.moduleName === undefined || row.moduleName === options.name))
    if (!owned) continue
    const override = item.override
    if (!isJsonValue(override)) throw new Error(`插件 ${bundle.name} 的配置 ${options.id} 含有无法导出的非 JSON 值`)
    if (!isPlainObject(override) || Object.keys(override).length === 0) continue
    rows.push({ id: options.id, name: options.name, config: cloneJson(override) })
  }
  return rows
}

/* ------------------------------------------------------------------ import */

/**
 * Decompress and validate an exported plugin archive.
 * @param compressed - the uploaded `.tar.gz` bytes.
 * @param limits - optional caps; defaults are the Host route's limits.
 * @returns `{ manifest, plugins }` where each plugin carries its files as buffers.
 * @throws when the archive is not a well-formed plugin bundle.
 */
export function parseImportArchive(compressed, limits = {}) {
  if (!Buffer.isBuffer(compressed)) throw new Error('归档数据不是缓冲区')
  const maxUnpackedBytes = limits.maxUnpackedBytes ?? 512 * 1024 * 1024
  let tar
  try {
    tar = gunzipSync(compressed, { maxOutputLength: maxUnpackedBytes })
  } catch {
    throw new Error('归档不是有效的 gzip 文件，或解压后过大')
  }
  const entries = parseTar(tar, {
    maxEntries: limits.maxEntries ?? 100000,
    maxTotalBytes: maxUnpackedBytes,
  })
  let rawManifest
  const pluginFiles = new Map()
  const seenPaths = new Set()
  for (const entry of entries) {
    const segments = archivePathSegments(entry.path)
    if (seenPaths.has(entry.path)) throw new Error('归档中包含重复的文件路径')
    seenPaths.add(entry.path)
    if (segments.length === 1 && segments[0] === 'manifest.json') {
      if (rawManifest !== undefined) throw new Error('归档中有多个 manifest.json')
      if (entry.data.length > MAX_MANIFEST_BYTES) throw new Error('归档清单过大')
      try {
        rawManifest = JSON.parse(entry.data.toString('utf8'))
      } catch {
        throw new Error('归档清单不是有效的 JSON')
      }
      continue
    }
    if (segments[0] !== 'plugins' || segments.length < 3) throw new Error(`归档中包含未知条目 ${entry.path}`)
    if (!/^(?:0|[1-9][0-9]*)$/u.test(segments[1])) throw new Error(`归档中包含未知条目 ${entry.path}`)
    const index = Number(segments[1])
    const relative = segments.slice(2)
    if (relative.some(part => part === 'node_modules' || part === '.git')) {
      throw new Error('归档不能包含 node_modules 或 .git')
    }
    let files = pluginFiles.get(index)
    if (files === undefined) {
      files = []
      pluginFiles.set(index, files)
    }
    files.push({ path: relative.join('/'), data: entry.data, mode: entry.mode, mtime: entry.mtime })
  }
  if (rawManifest === undefined) throw new Error('归档中缺少 manifest.json')
  const validated = validateArchiveManifest(rawManifest)
  if (validated.error !== undefined) throw new Error(validated.error)
  const manifest = validated.manifest
  for (const index of pluginFiles.keys()) {
    if (index >= manifest.plugins.length) throw new Error('归档中包含清单未列出的插件文件')
  }
  const plugins = []
  for (const [index, plugin] of manifest.plugins.entries()) {
    const files = pluginFiles.get(index) ?? []
    if (files.length === 0) throw new Error(`归档缺少插件 ${plugin.name} 的文件`)
    if (new Set(files.map(file => file.path)).size !== files.length) {
      throw new Error(`插件 ${plugin.name} 有重复的文件路径`)
    }
    const manifestFile = files.find(file => file.path === 'package.json')
    if (manifestFile === undefined) throw new Error(`归档缺少插件 ${plugin.name} 的 package.json`)
    if (manifestFile.data.length > 1024 * 1024) throw new Error(`插件 ${plugin.name} 的 package.json 过大`)
    let packageJson
    try {
      packageJson = JSON.parse(manifestFile.data.toString('utf8'))
    } catch {
      throw new Error(`插件 ${plugin.name} 的 package.json 不是有效的 JSON`)
    }
    if (!isPlainObject(packageJson) || packageJson.name !== plugin.name || packageJson.version !== plugin.version) {
      throw new Error(`插件 ${plugin.name} 的文件与归档清单不一致`)
    }
    if (!isPlainObject(packageJson.dsh) || !isPlainObject(packageJson.dsh.bundle)) {
      throw new Error(`插件 ${plugin.name} 不是可安装的 dsh 组合包`)
    }
    plugins.push({ ...plugin, files, packageJson })
  }
  return { manifest, plugins }
}
