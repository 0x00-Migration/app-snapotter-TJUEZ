// The HTTP routes of the SnapOtter backend.
//
//   POST   /api/uploads                {name,size}            -> {id,...}   announce a file
//   PUT    /api/uploads/:id?offset=N   raw bytes (<= 16 MiB)  -> {received,complete}
//   POST   /api/jobs                   {tool,uploadIds,settings,batch?}
//   POST   /api/batches                {tool,settings,uploadIds:[...]}  one job per file
//   GET    /api/jobs[?batch=x]         the job list
//   GET    /api/jobs/:id               one job
//   POST   /api/jobs/:id/retry         queue a failed or cancelled job again
//   DELETE /api/jobs/:id               cancel a job, or forget a finished one
//   GET    /api/jobs/:id/result        the result file (download)
//   GET    /api/jobs/:id/result/range?offset=&length=   a piece of it (for saving through acde:fs)
//   POST   /api/preview?format=&mode=&quality=&targetSizeKb=&maxWidth=   raw image bytes (<= 32 MiB) -> the result as it would be saved,
//                                      with its sizes in x-input-bytes, x-output-bytes, x-width, x-height, x-note
//   GET    /api/events                 server-sent events: a snapshot, then every job change
//   GET    /api/samples                the bundled sample files (made on first request): [{name,size,kind}]
//   GET    /api/samples/:name          one sample file
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JobError, compressImage, ffmpegAvailable } from './convert'
import { MIME } from './formats'
import type { Store } from './queue'
import { ensureSamples, readSample } from './samples'
import { imageSettings, settingsFor } from './settings'
import { TOOLS, type Tool } from './tools'

const MAX_CHUNK = 16 * 1024 * 1024
const MAX_PREVIEW = 32 * 1024 * 1024
const MAX_UPLOAD = 8 * 1024 * 1024 * 1024
const clipBatch = (value: string) => value.slice(0, 80)

export function createApp(store: Store) {
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const fail = (error: unknown) => {
    if (error instanceof JobError) return json({ error: error.message, code: error.code }, error.code === 'not_found' ? 404 : 400)
    console.error(error)
    // the detail (it can hold file paths) stays in the log
    return json({ error: 'Something went wrong inside the app. Try again; if it keeps happening, restart the app.', code: 'failed' }, 500)
  }
  const publicUpload = ({ id, name, size, received, kind, complete }: ReturnType<Store['createUpload']>) => ({ id, name, size, received, kind, complete })

  async function body(request: Request): Promise<Record<string, unknown>> {
    try {
      const value = await request.json()
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  // A repeated request (the page sends it again when no answer came) gets the answer of the first one.
  const answers = new Map<string, unknown>()
  function once<T>(input: Record<string, unknown>, make: () => T): T {
    const key = typeof input.requestId === 'string' && input.requestId.length <= 80 ? input.requestId : null
    if (key && answers.has(key)) return answers.get(key) as T
    const answer = make()
    if (key) {
      answers.set(key, answer)
      if (answers.size > 200) answers.delete(answers.keys().next().value as string)
    }
    return answer
  }

  function addJob(tool: unknown, uploadIds: string[], rawSettings: unknown, batch: string | null) {
    if (!TOOLS.includes(tool as Tool)) throw new JobError(`tool must be one of: ${TOOLS.join(', ')}`, 'bad_settings')
    const settings = settingsFor(tool as Tool, rawSettings as Record<string, unknown> | undefined)
    return store.add({ tool: tool as Tool, uploadIds, settings, batch })
  }

  function events(request: Request): Response {
    const encoder = new TextEncoder()
    let cleanup = () => {}
    const stream = new ReadableStream({
      start(controller) {
        const send = (data: unknown) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
          } catch {
            cleanup()
          }
        }
        send({ type: 'snapshot', jobs: store.list() })
        const unsubscribe = store.subscribe((job) => send({ type: 'job', job }))
        // A comment line every few seconds keeps proxies and the server's idle timer from closing the stream.
        const beat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'))
          } catch {
            cleanup()
          }
        }, 4000)
        cleanup = () => {
          clearInterval(beat)
          unsubscribe()
        }
        request.signal.addEventListener('abort', cleanup)
      },
      cancel() {
        cleanup()
      },
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
  }

  // One preview at a time: each decodes a whole picture, and the app shares 1 GiB with the page.
  let previewQueue: Promise<unknown> = Promise.resolve()

  /** Compress the posted picture with the settings in the query and return it, so the page can show it beside the original. */
  async function preview(request: Request, url: URL): Promise<Response> {
    const settings = imageSettings(Object.fromEntries(url.searchParams))
    if (Number(request.headers.get('content-length')) > MAX_PREVIEW) throw new JobError('This picture is too large to preview (limit 32 MB); the conversion itself has no such limit.', 'too_large')
    const bytes = new Uint8Array(await request.arrayBuffer())
    if (bytes.length === 0) throw new JobError('Send the picture as the request body.', 'bad_input')
    if (bytes.length > MAX_PREVIEW) throw new JobError('This picture is too large to preview (limit 32 MB); the conversion itself has no such limit.', 'too_large')
    const run = async () => {
      const dir = await mkdtemp(join(store.dir, 'preview-'))
      try {
        await writeFile(join(dir, 'in'), bytes)
        const result = await compressImage(join(dir, 'in'), join(dir, 'out'), settings)
        const out = Bun.file(join(dir, 'out'))
        const body = new Uint8Array(await out.arrayBuffer())
        return new Response(body, {
          headers: {
            'content-type': MIME[result.format] ?? 'application/octet-stream',
            'x-input-bytes': String(result.inputBytes),
            'x-output-bytes': String(result.outputBytes),
            'x-width': String(result.width),
            'x-height': String(result.height),
            'x-format': result.format,
            'x-note': encodeURIComponent(result.note ?? ''),
            'access-control-expose-headers': 'x-input-bytes, x-output-bytes, x-width, x-height, x-format, x-note',
          },
        })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
    const turn = previewQueue.then(run, run)
    previewQueue = turn.catch(() => {})
    return turn
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method
    try {
      if (path === '/api/health') return json({ ok: true, app: 'snapotter', ffmpeg: ffmpegAvailable() })
      if (path === '/api/events') return events(request)
      if (path === '/api/preview' && method === 'POST') return await preview(request, url)
      if (path === '/api/samples' && method === 'GET') return json({ samples: await ensureSamples(store.dir) })
      if (path.startsWith('/api/samples/') && method === 'GET') {
        const name = decodeURIComponent(path.slice('/api/samples/'.length))
        const bytes = readSample(store.dir, name)
        if (!bytes) throw new JobError(`${name} is not a sample file`, 'not_found')
        return new Response(bytes, { headers: { 'content-type': MIME[name.split('.').pop()!] ?? 'application/octet-stream', 'content-length': String(bytes.length) } })
      }

      if (path === '/api/uploads' && method === 'POST') {
        const input = await body(request)
        const size = Number(input.size)
        if (typeof input.name !== 'string' || !Number.isInteger(size) || size < 0) throw new JobError('name and size are required', 'bad_input')
        if (size > MAX_UPLOAD) throw new JobError('This file is larger than the 8 GB the app takes.', 'too_large')
        return json(publicUpload(store.createUpload(input.name, size)))
      }
      let match = /^\/api\/uploads\/([\w-]+)$/.exec(path)
      if (match) {
        const info = store.uploads.get(match[1])
        if (method === 'GET') return info ? json(publicUpload(info)) : json({ error: 'unknown upload', code: 'not_found' }, 404)
        if (method === 'PUT') {
          const offset = Number(url.searchParams.get('offset') ?? 0)
          if (!Number.isInteger(offset)) throw new JobError('offset must be a whole number', 'bad_chunk')
          if (Number(request.headers.get('content-length')) > MAX_CHUNK) throw new JobError('chunk too large', 'bad_chunk')
          const bytes = new Uint8Array(await request.arrayBuffer())
          if (bytes.length > MAX_CHUNK) throw new JobError('chunk too large', 'bad_chunk')
          return json(publicUpload(await store.writeChunk(match[1], offset, bytes)))
        }
        if (method === 'DELETE') {
          await store.removeUpload(match[1])
          return json({ ok: true })
        }
      }

      if (path === '/api/jobs' && method === 'POST') {
        const input = await body(request)
        const ids = Array.isArray(input.uploadIds) ? input.uploadIds.map(String) : typeof input.uploadId === 'string' ? [input.uploadId] : []
        return json(once(input, () => addJob(input.tool, ids, input.settings, typeof input.batch === 'string' ? clipBatch(input.batch) : null)), 201)
      }
      if (path === '/api/batches' && method === 'POST') {
        const input = await body(request)
        const ids = Array.isArray(input.uploadIds) ? input.uploadIds.map(String) : []
        if (ids.length === 0) throw new JobError('uploadIds is required', 'bad_input')
        const batch = typeof input.batch === 'string' && input.batch ? clipBatch(input.batch) : `batch-${Date.now().toString(36)}`
        return json(once(input, () => ({ batch, jobs: ids.map((id) => addJob(input.tool, [id], input.settings, batch)) })), 201)
      }
      if (path === '/api/jobs' && method === 'GET') {
        const batch = url.searchParams.get('batch')
        return json({ jobs: store.list().filter((job) => !batch || job.batch === batch) })
      }
      match = /^\/api\/jobs\/([\w-]+)\/retry$/.exec(path)
      if (match && method === 'POST') {
        const input = await body(request)
        return json(once(input, () => store.retry(match![1])), 201)
      }
      match = /^\/api\/jobs\/([\w-]+)(\/result(?:\/range)?)?$/.exec(path)
      if (match) {
        const job = store.jobs.get(match[1])
        if (!job) return json({ error: 'unknown job', code: 'not_found' }, 404)
        if (!match[2]) {
          if (method === 'GET') return json(job)
          if (method === 'DELETE') {
            if (job.status === 'running' || job.status === 'queued') {
              store.cancel(job.id)
              return json({ ok: true, cancelled: true })
            }
            await store.remove(job.id)
            return json({ ok: true, removed: true })
          }
        } else if (method === 'GET') {
          const file = store.outputPath(job)
          if (!file || job.status !== 'done') return json({ error: 'this job has no result', code: 'not_found' }, 404)
          const handle = Bun.file(file)
          if (match[2] === '/result/range') {
            const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0))
            const length = Math.min(MAX_CHUNK, Math.max(0, Number(url.searchParams.get('length') ?? MAX_CHUNK)))
            return new Response(handle.slice(offset, offset + length), { headers: { 'content-type': 'application/octet-stream', 'x-file-size': String(handle.size) } })
          }
          const name = encodeURIComponent(job.result!.name)
          return new Response(handle, {
            headers: { 'content-type': job.result!.mime, 'content-length': String(handle.size), 'content-disposition': `attachment; filename*=UTF-8''${name}`, 'x-content-type-options': 'nosniff' },
          })
        }
      }
    } catch (error) {
      return fail(error)
    }
    return json({ error: 'not found', code: 'not_found' }, 404)
  }
}
