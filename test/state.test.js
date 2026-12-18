import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { loadState, saveState } from '../bot/state.js'

test('atomic state round trip, replacement and invalid file handling', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dlmm-'))
  const path = join(dir, 'state.json')

  t.after(() => rm(dir, { recursive: true, force: true }))

  const state = await loadState(path)

  assert.deepEqual(state, {
    open: {},
    history: [],
    circuit: { losses: 0, errors: [], until: 0 }
  })

  state.open.position = { deposit: '1000000000', outSince: 100 }
  await saveState(path, state)
  assert.deepEqual(await loadState(path), state)

  delete state.open.position
  state.history.push({ reason: 'stop loss', pnlLamports: '-95000000' })
  await saveState(path, state)
  assert.deepEqual(await loadState(path), state)
  assert.deepEqual(await readdir(dir), ['state.json'])

  await writeFile(path, '{')
  await assert.rejects(loadState(path), SyntaxError)
})
