import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const release = join(root, 'release')
const desktopOutput = join(root, 'build', 'worker')
const desktop = process.argv.includes('--desktop')
const npmCli = process.env.npm_execpath
if (!npmCli) throw new Error('Run npm run package:worker to build the worker package.')
const staging = await mkdtemp(join(tmpdir(), 'merocosm-worker-package-'))

try {
  const app = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const bundle = await build({
    root, configFile: false, envDir: false,
    build: {
      ssr: fileURLToPath(import.meta.resolve('../build/src/daemon/worker-entry.js')), outDir: staging, emptyOutDir: false, target: 'node24', minify: false,
      rolldownOptions: { output: { entryFileNames: 'worker.mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' } },
    },
  })
  const files = bundle.output.map(output => output.fileName)
  const imports = bundle.output.filter(output => output.type === 'chunk').flatMap(output => [...output.imports, ...output.dynamicImports])
  const dependencies = {}
  for (const specifier of imports) {
    if (isBuiltin(specifier) || files.includes(specifier)) continue
    const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
    const version = lock.packages['node_modules/' + name]?.version
    if (!app.dependencies[name] || !version) throw new Error('Worker bundle depends on an undeclared package: ' + specifier)
    dependencies[name] = version
  }

  const manifest = {
    name: '@merocosm/worker', version: app.version, description: 'Headless A2A worker for Merocosm swarms',
    license: app.license, homepage: app.homepage, engines: app.engines,
    bin: { 'merocosm-worker': 'worker.mjs' }, files: [...files, 'LICENSE'], dependencies,
    bundleDependencies: Object.keys(dependencies),
  }
  lock.name = manifest.name
  lock.version = manifest.version
  lock.packages[''] = { name: manifest.name, version: manifest.version, license: manifest.license,
    engines: manifest.engines, bundleDependencies: manifest.bundleDependencies, dependencies }
  await Promise.all([
    writeFile(join(staging, 'package.json'), JSON.stringify(manifest, null, 2) + '\n'),
    writeFile(join(staging, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n'),
    chmod(join(staging, 'worker.mjs'), 0o755),
    copyFile(join(root, 'LICENSE'), join(staging, 'LICENSE')),
    mkdir(desktop ? desktopOutput : release, { recursive: true }),
  ])
  execFileSync(process.execPath, [npmCli, 'ci', '--prefer-offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staging, stdio: 'inherit' })
  execFileSync(process.execPath, [join(staging, 'worker.mjs'), '--help'], { cwd: staging, stdio: 'ignore' })
  const archive = execFileSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--quiet', '--pack-destination', desktop ? staging : release],
    { cwd: staging, encoding: 'utf8' }).trim()
  if (desktop) await copyFile(join(staging, archive), join(desktopOutput, 'merocosm-worker.tgz'))
  else console.log(join(release, archive))
} finally {
  await rm(staging, { recursive: true, force: true })
}
