import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { buildUserscript } from '../lib/userscript.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const { code, config } = buildUserscript({
  target: 'ccw',
  preset: 'full',
  title: 'Arena Forge · CCW 外挂工坊',
  version: pkg.version,
})
const target = join(root, 'userscript', 'arena-forge.user.js')
await writeFile(target, code, 'utf8')
console.log(`wrote ${target} (${code.length} chars, features: ${config.features.join(', ')})`)
