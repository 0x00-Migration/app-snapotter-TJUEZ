// Copies the action list of src/action-defs.js into acde.config.jsonc (between the BEGIN/END markers).
// Run it after changing action-defs.js:  bun scripts/gen-actions.js
import { readFileSync, writeFileSync } from 'node:fs'
import { ACTIONS } from '../src/action-defs.js'

const file = new URL('../acde.config.jsonc', import.meta.url)
const text = readFileSync(file, 'utf8')
const begin = '// BEGIN GENERATED ACTIONS'
const end = '// END GENERATED ACTIONS'
const from = text.indexOf(begin)
const to = text.indexOf(end)
if (from < 0 || to < from) throw new Error('markers not found in acde.config.jsonc')
const body = JSON.stringify(ACTIONS, null, 2).replace(/^/gm, '  ').trimStart()
const out = `${text.slice(0, from)}${begin}\n  "actions": ${body}\n  ${text.slice(to)}`
writeFileSync(file, out)
console.log(`wrote ${ACTIONS.length} actions to acde.config.jsonc`)
