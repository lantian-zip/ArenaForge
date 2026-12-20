import { readFile, readdir, stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, relative } from 'node:path'
import vm from 'node:vm'
import { buildUserscript } from '../lib/userscript.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const failures = []
const ok = (condition, message) => { if (!condition) failures.push(message) }

async function listFiles(directory, predicate) {
  const out = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...await listFiles(full, predicate))
    else if (predicate(entry.name)) out.push(full)
  }
  return out
}

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
ok(pkg.name === 'dsh-arena-forge', 'package name must be dsh-arena-forge')
ok(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'package.json must declare dsh.bundle.patch')
ok(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, 'package.json must declare engines.dsh')
for (const file of ['index.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE', 'NOTICE.md', 'LICENSES/dsh-purge-MIT.txt', 'assets/userscript.template.js']) {
  try { await stat(join(root, file)) } catch { failures.push(`missing ${file}`) }
}

const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8').catch(() => '')
ok(patch.includes('name: dsh-arena-forge'), 'cordis.patch.yml must insert package dsh-arena-forge')
ok(patch.includes('id: arena-forge'), 'cordis.patch.yml must use id arena-forge')

for (const name of ['en', 'zh']) {
  try {
    const data = JSON.parse(await readFile(join(root, 'locale', `${name}.json`), 'utf8'))
    ok(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${name}.json meta.title is missing`)
    ok(typeof data.meta?.description === 'string' && data.meta.description.length > 0, `locale/${name}.json meta.description is missing`)
    ok(data.meta?.detail === 'docs/DETAIL.md', `locale/${name}.json meta.detail must point at docs/DETAIL.md`)
  } catch (error) {
    failures.push(`locale/${name}.json is invalid: ${error.message}`)
  }
}
try {
  const icon = await readFile(join(root, 'icon.svg'))
  ok(icon.length < 256 * 1024, 'icon.svg exceeds 256 KiB')
  ok(icon.toString('utf8').trimStart().startsWith('<svg'), 'icon.svg is not an SVG')
} catch (error) { failures.push(`icon.svg unreadable: ${error.message}`) }

const built = buildUserscript({
  target: 'ccw',
  preset: 'full',
  title: 'Arena Forge · CCW 外挂工坊',
  version: pkg.version,
})
try {
  const committed = await readFile(join(root, 'userscript', 'arena-forge.user.js'), 'utf8')
  ok(committed === built.code, 'userscript/arena-forge.user.js is stale; run npm run build')
  ok(!/__(?:TITLE|VERSION|DESCRIPTION|MATCH_LINES|CONFIG)__/.test(committed), 'built userscript contains unresolved template tokens')
  try { new vm.Script(committed, { filename: 'userscript/arena-forge.user.js' }) }
  catch (error) { failures.push(`userscript syntax error: ${error.message}`) }
} catch (error) { failures.push(`userscript/arena-forge.user.js unreadable: ${error.message}`) }

// ES modules cannot be compiled with vm.Script; importing them checks their
// syntax without spawning a child process (which sandboxed runners may deny).
for (const file of [join(root, 'index.js'), ...(await listFiles(join(root, 'lib'), name => name.endsWith('.js')))]) {
  try { await import(pathToFileURL(file).href) }
  catch (error) { failures.push(`module import failed: ${relative(root, file)}\n${error.stack || error}`) }
}
// scripts/build-userscript.mjs is exercised by `npm run build`; importing it
// here would rewrite the tracked artifact as a side effect of a read-only check.

if (failures.length > 0) {
  console.error('Arena Forge check failed:')
  for (const failure of failures) console.error(' - ' + failure)
  process.exit(1)
}
console.log('Arena Forge check passed: package metadata, locales, icon, modules, and built userscript are consistent.')
