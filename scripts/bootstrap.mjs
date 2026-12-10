import { execFileSync } from 'node:child_process'
import { lstat, mkdir, readFile, readlink, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const studio = fileURLToPath(new URL('..', import.meta.url))
const staging = join(studio, '.dependencies')
const core = resolve(process.env.MEROCOSM_CORE_DIR ?? join(studio, '../merocosm'))
const worlds = resolve(process.env.MEROCOSM_WORLDS_DIR ?? join(studio, '../merocosm-worlds'))
const frozenLock = process.argv.includes('--frozen-lock')
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' })
const dependencies = [
  { directory: core, name: '@merocosm/core', build: 'build' },
  { directory: worlds, name: '@merocosm/worlds', build: 'build:library' },
]
const packages = []

await mkdir(staging, { recursive: true })
for (const { directory, name, build } of dependencies) {
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  if (manifest.name !== name) throw new Error(`Expected ${name} at ${directory}.`)
  npm(directory, 'ci', '--ignore-scripts', '--no-audit', '--no-fund')
  npm(directory, 'run', build)
  const [archive] = JSON.parse(execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', '--ignore-scripts', '--json', '--pack-destination', staging,
  ], { cwd: directory, encoding: 'utf8' }))
  const { version, license, dependencies, peerDependencies, bin, engines } = manifest
  packages.push({
    name, version, resolved: 'file:.dependencies/' + archive.filename, integrity: archive.integrity,
    license, dependencies, peerDependencies, bin, engines,
  })
}

// Link the 3D LUMA asset tree from Merocosm Worlds into Studio's public/ directory.
const worldsPublic = await realpath(join(worlds, 'public'))
const studioPublic = join(studio, 'public')
const existing = await lstat(studioPublic).catch(error => {
  if (error.code !== 'ENOENT') throw error
})
if (existing) {
  if (!existing.isSymbolicLink()) throw new Error('Move the existing Studio public folder before linking Merocosm Worlds assets.')
  if (resolve(studio, await readlink(studioPublic)) !== worldsPublic) {
    await unlink(studioPublic)
    await symlink(worldsPublic, studioPublic, 'junction')
  }
} else {
  await symlink(worldsPublic, studioPublic, 'junction')
}

if (!frozenLock) {
  const lockPath = join(studio, 'package-lock.json')
  const lock = JSON.parse(await readFile(lockPath, 'utf8'))
  const { name, version, license, dependencies: deps, devDependencies, bin, engines } = JSON.parse(await readFile(join(studio, 'package.json'), 'utf8'))
  lock.name = name
  lock.packages[''] = { name, version, license, dependencies: deps, devDependencies, bin, engines }
  for (const entry of packages) lock.packages['node_modules/' + entry.name] = entry
  await writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n')
}
npm(studio, 'ci', '--no-audit', '--no-fund')
