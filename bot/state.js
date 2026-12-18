import { readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

export const readJson = async (path, initial) => {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return initial

    throw error
  }
}

export const loadState = (path) =>
  readJson(path, {
    open: {},
    history: [],
    circuit: { errors: [], losses: 0, until: 0 }
  })

export const saveState = async (path, state) => {
  const temp = `${ path }.${ randomUUID() }`
  const json = JSON.stringify(
    state,
    (_, value) => (typeof value === 'bigint' ? String(value) : value),
    2
  )

  await writeFile(temp, json, { flag: 'wx', mode: 0o600 })
  await rename(temp, path)
}
