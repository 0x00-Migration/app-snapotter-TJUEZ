// Talks to the backend (server.ts): chunked uploads, jobs, and the live event stream.
const CHUNK = 8 * 1024 * 1024

// The runtime now and then never answers a request (seen on acdev 1.2.3 with jan and with this app), so no request is
// left to wait for ever: each try has a time limit and a failed try is made again, up to three more times.
// Requests that create something carry a requestId, so the backend gives the same answer to a repeat instead of
// creating a second job.
const TRY_MS = 30_000
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

async function tryFetch(path, init, read, ms = TRY_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    const response = await fetch(path, { ...init, signal: controller.signal })
    return await read(response)
  } finally {
    clearTimeout(timer)
  }
}

async function withRetries(path, init, read) {
  let lastError
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await tryFetch(path, init, read)
    } catch (error) {
      if (error.final) throw error
      lastError = error.name === 'AbortError' ? new Error('the app did not answer in time') : error
      await wait(250 * (attempt + 1))
    }
  }
  throw lastError
}

async function request(method, path, body) {
  const init = { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }
  let tries = 0
  return await withRetries(path, init, async (response) => {
    tries++
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      // a repeated delete finds nothing left to delete: that is what was asked for
      if (method === 'DELETE' && response.status === 404 && tries > 1) return { ok: true, removed: true }
      throw Object.assign(new Error(data.error ?? `HTTP ${response.status}`), { code: data.code ?? 'failed', final: true })
    }
    return data
  })
}

/** Send one piece: a piece is written at its offset, so sending it again is harmless. */
async function sendPiece(id, offset, bytes) {
  await withRetries(`/api/uploads/${id}?offset=${offset}`, { method: 'PUT', body: bytes }, async (response) => {
    if (response.ok) return
    const data = await response.json().catch(() => ({}))
    throw Object.assign(new Error(data.error ?? `HTTP ${response.status}`), { final: response.status < 500 && response.status !== 408 })
  })
}

/**
 * Upload anything with a size and a way to read a byte range: `read(offset, length) -> Promise<Uint8Array|ArrayBuffer>`.
 * A browser File reads with slice(); a file in a folder the app may use reads with acde:fs.readRange.
 */
export async function uploadSource({ name, size, read }, onProgress = () => {}) {
  const info = await request('POST', '/api/uploads', { name, size })
  for (let offset = 0; offset < size; offset += CHUNK) {
    const bytes = await read(offset, Math.min(CHUNK, size - offset))
    await sendPiece(info.id, offset, bytes)
    onProgress(Math.min(1, (offset + CHUNK) / size))
  }
  onProgress(1)
  return info
}

export const uploadFile = (file, onProgress) =>
  uploadSource({ name: file.name, size: file.size, read: async (offset, length) => await file.slice(offset, offset + length).arrayBuffer() }, onProgress)

export const createJob = (tool, uploadIds, settings, batch) => request('POST', '/api/jobs', { tool, uploadIds, settings, batch, requestId: newId() })
export const createBatch = (tool, uploadIds, settings, batch) => request('POST', '/api/batches', { tool, uploadIds, settings, batch, requestId: newId() })
export const listJobs = () => request('GET', '/api/jobs').then((data) => data.jobs)

/** One quick look at the job list, no repeats: the caller asks again in a moment anyway. */
export const peekJobs = () => tryFetch('/api/jobs', {}, async (response) => (await response.json()).jobs, 5000)
export const getJob = (id) => request('GET', `/api/jobs/${id}`)
export const retryJob = (id) => request('POST', `/api/jobs/${id}/retry`, { requestId: newId() })
export const cancelOrRemove = (id) => request('DELETE', `/api/jobs/${id}`)
export const resultUrl = (id) => `/api/jobs/${id}/result`
export const resultRange = (id, offset, length) =>
  withRetries(`/api/jobs/${id}/result/range?offset=${offset}&length=${length}`, {}, async (response) => {
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { final: response.status < 500 })
    return new Uint8Array(await response.arrayBuffer())
  })

/**
 * The live stream: a snapshot of every job, then one event per change. EventSource reconnects by itself;
 * every reconnect starts with a new snapshot, so nothing is lost across a gap.
 */
export function subscribe({ onSnapshot, onJob, onState }) {
  const source = new EventSource('/api/events')
  source.onopen = () => onState('open')
  source.onerror = () => onState('retry')
  source.onmessage = (event) => {
    const data = JSON.parse(event.data)
    if (data.type === 'snapshot') onSnapshot(data.jobs)
    else if (data.type === 'job') onJob(data.job)
  }
  return () => source.close()
}
