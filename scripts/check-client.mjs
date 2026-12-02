/**
 * Static sanity check for the plain-JavaScript Client bundle.
 *
 * `node --check` only catches syntax errors, so a reference to a nonexistent variable (for example a style object that
 * was never defined) passes it and only fails when the tab renders. This script parses client.js with acorn and reports
 * identifiers that are used but never declared in the module or by the browser.
 *
 * This is an approximate check: declarations are collected globally, not per scope, so a block-scoped name used outside
 * its block is not caught. It also skips acorn's own scoping rules for hoisting edge cases.
 *
 * Usage: node scripts/check-client.mjs [file ...]
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)

/** Load acorn from wherever this installation keeps it, without pinning one Node version's global prefix. */
function loadAcorn() {
  const candidates = [
    () => require.resolve('acorn'),
    () => require.resolve('acorn', { paths: [process.env.DSH_INSTALL_DIR ?? ''] }),
    () => require.resolve('acorn', { paths: [resolve(process.env.DSH_INSTALL_DIR ?? '.', 'node_modules')] }),
  ]
  for (const candidate of candidates) {
    try {
      return candidate()
    } catch {
      // try the next anchor
    }
  }
  console.error('acorn not found: run this with DSH_INSTALL_DIR set to the dsh installation, or install acorn')
  process.exit(2)
}

const acorn = require(loadAcorn())

/** The files to check: every argument, or the bundle sources by default. */
const targets = process.argv.slice(2).length > 0
  ? process.argv.slice(2)
  : [resolve(new URL('../client.js', import.meta.url).pathname), resolve(new URL('../index.js', import.meta.url).pathname)]

/** Names the browser or the module loader provides. */
const KNOWN_GLOBALS = new Set([
  'window', 'document', 'globalThis', 'self', 'top', 'parent', 'console', 'fetch', 'URL', 'URLSearchParams',
  'AbortSignal', 'AbortController', 'crypto', 'Math', 'Date', 'JSON', 'Object', 'Array', 'String', 'Number',
  'Boolean', 'Symbol', 'Promise', 'Set', 'Map', 'WeakMap', 'WeakSet', 'RegExp', 'Error', 'TypeError', 'RangeError',
  'btoa', 'atob', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'navigator',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'localStorage', 'sessionStorage', 'location', 'performance', 'history', 'structuredClone', 'Intl',
  'process', 'Buffer', 'Response', 'Request', 'Headers', 'FormData', 'TextEncoder', 'TextDecoder',
  'ReadableStream', 'WritableStream', 'TransformStream',
  'undefined', 'NaN', 'Infinity', 'arguments', 'require', 'module', 'exports', 'React', 'HTMLElement',
])

const declared = new Set()
const used = new Map()

const declarePattern = node => {
  if (!node) return
  switch (node.type) {
    case 'Identifier': declared.add(node.name); break
    case 'ObjectPattern':
      for (const property of node.properties) {
        if (property.type === 'RestElement') declarePattern(property.argument)
        else declarePattern(property.value)
      }
      break
    case 'ArrayPattern':
      for (const element of node.elements) declarePattern(element)
      break
    case 'AssignmentPattern': declarePattern(node.left); break
    case 'RestElement': declarePattern(node.argument); break
    default: break
  }
}

const walk = (node, parent) => {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, parent)
    return
  }
  switch (node.type) {
    case 'VariableDeclaration':
      for (const declarator of node.declarations) declarePattern(declarator.id)
      break
    case 'FunctionDeclaration':
      if (node.id) declared.add(node.id.name)
      for (const param of node.params) declarePattern(param)
      break
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      if (node.id) declared.add(node.id.name)
      for (const param of node.params) declarePattern(param)
      break
    case 'ClassDeclaration':
      if (node.id) declared.add(node.id.name)
      break
    case 'ClassExpression':
      if (node.id) declared.add(node.id.name)
      break
    case 'CatchClause':
      declarePattern(node.param)
      break
    case 'ImportDeclaration':
      for (const specifier of node.specifiers) declared.add(specifier.local.name)
      break
    case 'Identifier':
      // Property keys, member properties, and labels are not variable reads.
      if (parent && (
        (parent.type === 'MemberExpression' && parent.property === node && !parent.computed)
        || (parent.type === 'Property' && parent.key === node && !parent.computed)
        || (parent.type === 'MethodDefinition' && parent.key === node)
        || parent.type === 'LabeledStatement'
        || parent.type === 'BreakStatement'
        || parent.type === 'ContinueStatement'
      )) return
      if (!used.has(node.name)) used.set(node.name, node.loc ? node.loc.start.line : 0)
      return
    default: break
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    walk(node[key], node)
  }
}

const failures = []
for (const target of targets) {
  const source = readFileSync(target, 'utf8')
  declared.clear()
  used.clear()
  let ast
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
  } catch (error) {
    failures.push(`${target}: parse failed: ${error.message}`)
    continue
  }
  walk(ast, undefined)
  const missing = [...used.entries()]
    .filter(([name]) => !declared.has(name) && !KNOWN_GLOBALS.has(name))
    .sort((left, right) => left[1] - right[1])
  if (missing.length === 0) {
    console.log(`ok: no undeclared identifiers in ${target}`)
    continue
  }
  failures.push(`undeclared identifiers in ${target}:`)
  for (const [name, line] of missing) failures.push(`  line ${line}: ${name}`)
}

if (failures.length === 0) process.exit(0)
for (const line of failures) console.error(line)
process.exit(1)
