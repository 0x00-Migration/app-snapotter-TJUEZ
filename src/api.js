// Talks to the backend (server.ts): chunked uploads, jobs, and the live event stream.
const CHUNK = 8 * 1024 * 1024

async function request(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error ?? `HTTP ${response.status}`), { code: data.code ?? 'failed' })
  return data
}

/** Send one piece, retrying a few times: a single request can be dropped without losing the upload. */
async function sendPiece(id, offset, bytes) {
  let lastError
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(`/api/uploads/${id}?offset=${offset}`, { method: 'PUT', body: bytes })
      if (response.ok) return
      const data = await response.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${response.status}`)
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
  throw lastError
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

export const createJob = (tool, uploadIds, settings, batch) => request('POST', '/api/jobs', { tool, uploadIds, settings, batch })
export const createBatch = (tool, uploadIds, settings, batch) => request('POST', '/api/batches', { tool, uploadIds, settings, batch })
export const listJobs = () => request('GET', '/api/jobs').then((data) => data.jobs)
export const getJob = (id) => request('GET', `/api/jobs/${id}`)
export const retryJob = (id) => request('POST', `/api/jobs/${id}/retry`)
export const cancelOrRemove = (id) => request('DELETE', `/api/jobs/${id}`)
export const resultUrl = (id) => `/api/jobs/${id}/result`
export const resultRange = async (id, offset, length) => {
  const response = await fetch(`/api/jobs/${id}/result/range?offset=${offset}&length=${length}`)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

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
