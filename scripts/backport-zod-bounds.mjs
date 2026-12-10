import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const dependencies = fileURLToPath(new URL('../node_modules/', import.meta.url))
const manifest = require.resolve('zod/package.json')
if (manifest !== join(dependencies, 'zod', 'package.json')) throw new Error('Install Merocosm’s dependencies in this checkout first.')
if (JSON.parse(readFileSync(manifest, 'utf8')).version !== '4.6.7') throw new Error('Review the bounds backport for the installed Zod version.')

function replaceOnce(source, before, after) {
  const first = source.indexOf(before)
  if (first === -1 || source.includes(before, first + before.length)) {
    throw new Error('The installed Zod code differs from the reviewed patch.')
  }
  return source.slice(0, first) + after + source.slice(first + before.length)
}

function withinClass(source, name, change) {
  const start = source.indexOf('class ' + name + ' extends ZodType {')
  const end = source.indexOf('\n' + name + '.create =', start)
  if (start === -1 || end === -1) throw new Error('Could not locate Zod class ' + name + '.')
  return source.slice(0, start) + change(source.slice(start, end)) + source.slice(end)
}

function patchV3(source, invalid) {
  const after = '                return ' + invalid + '; // Merocosm: reject the upper bound before parsing elements.\n'
  const arrays = withinClass(source, 'ZodArray', section => {
    const exactBefore = '                status.dirty();\n            }\n        }\n        if (def.minLength !== null) {'
    const exactAfter = '                if (tooBig) return ' + invalid + '; // Merocosm: reject the exact upper bound.\n' + exactBefore
    const maxBefore = '                status.dirty();\n            }\n        }\n        if (ctx.common.async) {'
    return replaceOnce(replaceOnce(section, exactBefore, exactAfter), maxBefore, after + maxBefore.slice(maxBefore.indexOf('\n') + 1))
  })
  return withinClass(arrays, 'ZodSet', section => {
    const before = '                status.dirty();\n            }\n        }\n        const valueType = this._def.valueType;'
    return replaceOnce(section, before, after + before.slice(before.indexOf('\n') + 1))
  })
}

const changes = []
for (const suffix of ['js', 'cjs']) {
  const path = join(dirname(manifest), 'v3', 'types.' + suffix)
  const source = readFileSync(path, 'utf8')
  const invalid = suffix === 'cjs' ? 'parseUtil_js_1.INVALID' : 'INVALID'
  if (!source.includes('Merocosm: reject the exact upper bound.')) changes.push([path, patchV3(source, invalid)])
}

// A2UI 0.16.1 uses the v3 API. Its runtime imports and declarations both use
// the compatibility entry point of the single installed Zod distribution.
for (const renderer of ['@a2ui/react', '@a2ui/web_core']) {
  const directory = join(dependencies, renderer)
  if (JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version !== '0.16.1') {
    throw new Error('Review the Zod compatibility imports for ' + renderer + '.')
  }
  const entry = require.resolve(renderer)
  if (!entry.startsWith(directory + sep) || createRequire(entry).resolve('zod/package.json') !== manifest) {
    throw new Error('Run npm ci to install the pinned renderer dependencies.')
  }
  let imports = 0
  for (const item of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!item.isFile() || !/\.(?:[cm]?[jt]s)$/.test(item.name)) continue
    const path = join(item.parentPath, item.name)
    if (path.slice(directory.length + 1).split(sep).includes('node_modules')) continue
    const source = readFileSync(path, 'utf8')
    const updated = source.replace(/(\b(?:from|import)\s*|\b(?:require|import)\(\s*)(['"])(zod(?:\/v3)?)\2/g,
      (_match, keyword, quote, specifier) => {
        imports++
        return keyword + quote + (specifier === 'zod' ? 'zod/v3' : specifier) + quote
      })
    if (updated !== source) changes.push([path, updated])
  }
  if (!imports) throw new Error('Could not locate Zod imports in ' + renderer + '.')
}

// Validate all patch anchors before changing any of the installations.
for (const [path, source] of changes) {
  const temporary = path + '.patch-' + process.pid
  try {
    writeFileSync(temporary, source, { flag: 'wx' })
    renameSync(temporary, path)
  } finally { rmSync(temporary, { force: true }) }
}
if (changes.length) console.log('Prepared the Zod compatibility layer in ' + changes.length + ' dependency files.')
