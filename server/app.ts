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
//   GET    /api/events                 server-sent events: a snapshot, then every job change
import { JobError, ffmpegAvailable } from './convert'
import type { Store, Tool } from './queue'
import { settingsFor } from './settings'

const MAX_CHUNK = 16 * 1024 * 1024
const TOOLS: Tool[] = ['compress-image', 'merge-pdf', 'convert-video']

export function createApp(store: Store) {
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const fail = (error: unknown) => {
    if (error instanceof JobError) return json({ error: error.message, code: error.code }, error.code === 'not_found' ? 404 : 400)
    console.error(error)
    return json({ error: error instanceof Error ? error.message : String(error), code: 'failed' }, 500)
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

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method
    try {
      if (path === '/api/health') return json({ ok: true, app: 'snapotter', ffmpeg: ffmpegAvailable() })
      if (path === '/api/events') return events(request)

      if (path === '/api/uploads' && method === 'POST') {
        const input = await body(request)
        const size = Number(input.size)
        if (typeof input.name !== 'string' || !Number.isInteger(size) || size < 0) throw new JobError('name and size are required', 'bad_input')
        return json(publicUpload(store.createUpload(input.name, size)))
      }
      let match = /^\/api\/uploads\/([\w-]+)$/.exec(path)
      if (match) {
        const info = store.uploads.get(match[1])
        if (method === 'GET') return info ? json(publicUpload(info)) : json({ error: 'unknown upload', code: 'not_found' }, 404)
        if (method === 'PUT') {
          const offset = Number(url.searchParams.get('offset') ?? 0)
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
        return json(addJob(input.tool, ids, input.settings, typeof input.batch === 'string' ? input.batch : null), 201)
      }
      if (path === '/api/batches' && method === 'POST') {
        const input = await body(request)
        const ids = Array.isArray(input.uploadIds) ? input.uploadIds.map(String) : []
        if (ids.length === 0) throw new JobError('uploadIds is required', 'bad_input')
        const batch = typeof input.batch === 'string' && input.batch ? input.batch : `batch-${Date.now().toString(36)}`
        const jobs = ids.map((id) => addJob(input.tool, [id], input.settings, batch))
        return json({ batch, jobs }, 201)
      }
      if (path === '/api/jobs' && method === 'GET') {
        const batch = url.searchParams.get('batch')
        return json({ jobs: store.list().filter((job) => !batch || job.batch === batch) })
      }
      match = /^\/api\/jobs\/([\w-]+)\/retry$/.exec(path)
      if (match && method === 'POST') return json(store.retry(match[1]), 201)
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
            headers: { 'content-type': job.result!.mime, 'content-length': String(handle.size), 'content-disposition': `attachment; filename*=UTF-8''${name}` },
          })
        }
      }
    } catch (error) {
      return fail(error)
    }
    return json({ error: 'not found', code: 'not_found' }, 404)
  }
}
