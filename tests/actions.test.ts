import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ACTIONS } from '../src/action-defs.js'

// acde.config.jsonc holds a copy of src/action-defs.js (written by scripts/gen-actions.js). Editing one without
// running the script would leave the assistant with a description that does not match what the page answers.
test('the actions in acde.config.jsonc are the ones in src/action-defs.js', () => {
  const text = readFileSync(new URL('../acde.config.jsonc', import.meta.url), 'utf8')
  const from = text.indexOf('// BEGIN GENERATED ACTIONS')
  const to = text.indexOf('// END GENERATED ACTIONS')
  expect(from).toBeGreaterThan(0)
  const block = text.slice(from, to).replace('// BEGIN GENERATED ACTIONS', '').trim().replace(/^"actions":\s*/, '').replace(/,\s*$/, '')
  expect(JSON.parse(block)).toEqual(JSON.parse(JSON.stringify(ACTIONS)))
})

test('every action has a description, an input schema that refuses unknown arguments, and a unique name', () => {
  const names = ACTIONS.map((a: any) => a.name)
  expect(new Set(names).size).toBe(names.length)
  for (const action of ACTIONS as any[]) {
    expect(action.description.length).toBeGreaterThan(30)
    expect(action.inputSchema.additionalProperties).toBe(false)
  }
})
