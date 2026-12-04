// Getting a result out of the app: a save dialog, or straight into the Downloads folder.
import { fs } from 'acde:fs'
import { resultRange, resultUrl } from './api.js'

const PIECE = 8 * 1024 * 1024

/** Ask where to put the file, then stream the result into it. Returns the saved file name, or null when cancelled. */
export async function saveWithPicker(job) {
  let handle
  try {
    handle = await window.showSaveFilePicker({ suggestedName: job.result.name })
  } catch (error) {
    if (error?.name === 'AbortError') return null
    throw error
  }
  const writable = await handle.createWritable()
  const response = await fetch(resultUrl(job.id))
  if (!response.ok || !response.body) {
    await writable.abort?.()
    throw new Error(`HTTP ${response.status}`)
  }
  await response.body.pipeTo(writable)
  return handle.name ?? job.result.name
}

/** Write the result into the user's Downloads folder (no dialog). Returns the file name written. */
export async function saveToDownloads(job) {
  const size = job.result.size
  const name = await freeName('downloads', job.result.name)
  const { id } = await fs.openWrite('downloads', name, { mkdirs: true })
  try {
    for (let offset = 0; offset < size; offset += PIECE) {
      await fs.writeChunk(id, offset, await resultRange(job.id, offset, Math.min(PIECE, size - offset)))
    }
    await fs.commitWrite(id)
  } catch (error) {
    await fs.abortWrite(id).catch(() => {})
    throw error
  }
  return name
}

async function freeName(root, wanted) {
  const { entries } = await fs.list(root, '.').catch(() => ({ entries: [] }))
  const taken = new Set(entries.map((entry) => entry.name))
  const dot = wanted.lastIndexOf('.')
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted
  const ext = dot > 0 ? wanted.slice(dot) : ''
  let candidate = wanted
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem} (${n})${ext}`
  return candidate
}
