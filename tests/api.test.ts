import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { ffmpegRuns, makeApp, pdf, photo, sampleVideo, upload } from './helpers'

type J = Record<string, any>

async function waitFor(call: ReturnType<typeof makeApp>['call'], id: string): Promise<J> {
  for (let i = 0; i < 600; i++) {
    const job = (await (await call('GET', `/api/jobs/${id}`)).json()) as J
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('job did not finish')
}

describe('uploads', () => {
  test('a file arrives in pieces and is complete at the end', async () => {
    const { call, store } = makeApp()
    const bytes = await photo()
    const id = await upload(call, 'p.png', bytes, 50_000)
    const info = (await (await call('GET', `/api/uploads/${id}`)).json()) as J
    expect(info).toMatchObject({ name: 'p.png', size: bytes.length, received: bytes.length, complete: true, kind: 'image' })
    expect(Buffer.from(readFileSync(store.uploadPath(id)!)).equals(Buffer.from(bytes))).toBe(true)
  })

  test('a retried piece is written again, not appended', async () => {
    const { call, store } = makeApp()
    const bytes = new Uint8Array(100).map((_, i) => i)
    const info = (await (await call('POST', '/api/uploads', { name: 'a.bin', size: 100 })).json()) as J
    await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, bytes.subarray(0, 60))
    await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, bytes.subarray(0, 60))
    await call('PUT', `/api/uploads/${info.id}?offset=60`, undefined, bytes.subarray(60))
    expect(Buffer.from(readFileSync(store.uploadPath(info.id)!)).equals(Buffer.from(bytes))).toBe(true)
  })

  test('a piece outside the announced size is refused; a path in the name is stripped', async () => {
    const { call, store } = makeApp()
    const info = (await (await call('POST', '/api/uploads', { name: '../../x.png', size: 10 })).json()) as J
    expect(info.name).toBe('x.png')
    const res = await call('PUT', `/api/uploads/${info.id}?offset=5`, undefined, new Uint8Array(10))
    expect(res.status).toBe(400)
    expect(store.uploads.get(info.id)!.received).toBe(0)
  })
})

describe('large uploads', () => {
  test('a 48 MB file arrives intact in 8 MiB pieces', async () => {
    const { call, store } = makeApp()
    const size = 48 * 1024 * 1024
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i += 4096) bytes[i] = (i / 4096) & 0xff
    const id = await upload(call, 'big.bin', bytes, 8 * 1024 * 1024)
    const info = (await (await call('GET', `/api/uploads/${id}`)).json()) as J
    expect(info).toMatchObject({ size, received: size, complete: true })
    const stored = readFileSync(store.uploadPath(id)!)
    expect(stored.length).toBe(size)
    expect(stored[4096 * 7]).toBe(7)
    expect(stored[size - 4096]).toBe(((size - 4096) / 4096) & 0xff)
  })
})

describe('compress and convert an image', () => {
  test('a PNG becomes a much smaller WebP', async () => {
    const { call } = makeApp()
    const bytes = await photo()
    const id = await upload(call, 'photo.png', bytes)
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp', quality: 60 } })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('photo.webp')
    expect(job.result.details).toMatchObject({ format: 'webp', width: 640, height: 480, inputBytes: bytes.length })
    expect(job.result.size).toBeLessThan(bytes.length)
    const out = await call('GET', `/api/jobs/${job.id}/result`)
    expect(out.headers.get('content-type')).toBe('image/webp')
    const data = Buffer.from(await out.arrayBuffer())
    expect((await sharp(data).metadata()).format).toBe('webp')
    expect(data.length).toBe(job.result.size)
  })

  test('same format with a lower quality shrinks a JPEG and keeps its name', async () => {
    const { call } = makeApp()
    const bytes = await photo(800, 600, 'jpeg')
    const id = await upload(call, 'holiday.jpg', bytes)
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { quality: '40' } })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('holiday.jpg')
    expect(job.result.size).toBeLessThan(bytes.length)
  })

  test('a target size is met', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'big.png', await photo(900, 700))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'jpeg', targetSizeKb: 40 } })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('done')
    expect(job.result.size).toBeLessThanOrEqual(40 * 1024)
    expect(job.result.details.quality).toBeGreaterThan(0)
  })

  test('the output is never bigger than the input when compressing the same format', async () => {
    const { call } = makeApp()
    const tiny = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png({ compressionLevel: 9 }).toBuffer())
    const id = await upload(call, 'tiny.png', tiny)
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { quality: 100 } })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('done')
    expect(job.result.size).toBeLessThanOrEqual(tiny.length)
  })

  test('a transparent PNG becomes a JPEG on a white background', async () => {
    const { call } = makeApp()
    const png = new Uint8Array(await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer())
    const id = await upload(call, 'clear.png', png)
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'jpeg' } })).json()) as J
    const job = await waitFor(call, created.id)
    const data = Buffer.from(await (await call('GET', `/api/jobs/${job.id}/result`)).arrayBuffer())
    const { data: pixel } = await sharp(data).raw().toBuffer({ resolveWithObject: true })
    expect(pixel[0]).toBeGreaterThan(240)
  })

  test('maxWidth scales the picture down', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'wide.png', await photo(800, 400))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp', maxWidth: 200 } })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.result.details).toMatchObject({ width: 200, height: 100 })
  })

  test('a file that is not an image fails with a readable reason', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'fake.png', new TextEncoder().encode('this is not a picture'))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: {} })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('failed')
    expect(job.errorCode).toBe('bad_input')
    expect(job.error).toContain('not an image')
  })

  test('the wrong kind of file is refused when the job is created', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'doc.pdf', await pdf(1))
    const res = await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as J).error).toContain('needs an image')
  })
})

describe('merge PDFs', () => {
  test('two PDFs become one with all pages in the given order', async () => {
    const { call } = makeApp()
    const a = await upload(call, 'a.pdf', await pdf(2))
    const b = await upload(call, 'b.pdf', await pdf(3))
    const created = (await (await call('POST', '/api/jobs', { tool: 'merge-pdf', uploadIds: [b, a] })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('done')
    expect(job.result.details.pages).toBe(5)
    expect(job.result.details.inputs.map((i: J) => i.name)).toEqual(['b.pdf', 'a.pdf'])
    const data = new Uint8Array(await (await call('GET', `/api/jobs/${job.id}/result`)).arrayBuffer())
    const merged = await PDFDocument.load(data)
    expect(merged.getPageCount()).toBe(5)
  })

  test('one file is not enough, and a broken PDF names the culprit', async () => {
    const { call } = makeApp()
    const a = await upload(call, 'a.pdf', await pdf(1))
    expect((await call('POST', '/api/jobs', { tool: 'merge-pdf', uploadIds: [a] })).status).toBe(400)
    const broken = await upload(call, 'broken.pdf', new TextEncoder().encode('%PDF-1.4 nonsense'))
    const created = (await (await call('POST', '/api/jobs', { tool: 'merge-pdf', uploadIds: [a, broken] })).json()) as J
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('failed')
    expect(job.error).toContain('broken.pdf')
  })
})

describe('batches and progress', () => {
  test('a batch makes one job per file, and every job reports done', async () => {
    const { call } = makeApp()
    const ids = []
    for (let i = 0; i < 4; i++) ids.push(await upload(call, `img${i}.png`, await photo(200 + i * 10, 150)))
    const res = await call('POST', '/api/batches', { tool: 'compress-image', uploadIds: ids, settings: { format: 'webp' }, batch: 'trip' })
    const { batch, jobs } = (await res.json()) as J
    expect(batch).toBe('trip')
    expect(jobs).toHaveLength(4)
    for (const job of jobs) expect((await waitFor(call, job.id)).status).toBe('done')
    const list = (await (await call('GET', '/api/jobs?batch=trip')).json()) as J
    expect(list.jobs).toHaveLength(4)
    expect(list.jobs.every((j: J) => j.progress === 1)).toBe(true)
  })

  test('the event stream starts with a snapshot, then reports each change', async () => {
    const { call, handle } = makeApp({ concurrency: 1 })
    const controller = new AbortController()
    const res = await handle(new Request('http://acde.local/api/events', { signal: controller.signal }))
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    const seen: J[] = []
    let buffer = ''
    const reading = (async () => {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        buffer += decoder.decode(value)
        let cut: number
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          if (block.startsWith('data: ')) seen.push(JSON.parse(block.slice(6)))
        }
      }
    })()
    const id = await upload(call, 'p.png', await photo(300, 200))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp' } })).json()) as J
    await waitFor(call, created.id)
    await new Promise((resolve) => setTimeout(resolve, 100))
    controller.abort()
    await reader.cancel().catch(() => {})
    await reading.catch(() => {})
    expect(seen[0].type).toBe('snapshot')
    const states = seen.filter((e) => e.type === 'job' && e.job.id === created.id).map((e) => e.job.status)
    expect(states[0]).toBe('queued')
    expect(states).toContain('running')
    expect(states.at(-1)).toBe('done')
  })

  test('a queued job can be cancelled, a finished one removed with its files', async () => {
    const { call, store } = makeApp({ concurrency: 1 })
    const a = await upload(call, 'a.png', await photo(900, 700))
    const b = await upload(call, 'b.png', await photo(300, 200))
    const first = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [a], settings: { format: 'avif', quality: 60 } })).json()) as J
    const second = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [b], settings: { format: 'webp' } })).json()) as J
    expect(((await (await call('DELETE', `/api/jobs/${second.id}`)).json()) as J).cancelled).toBe(true)
    expect((await waitFor(call, second.id)).status).toBe('cancelled')
    const done = await waitFor(call, first.id)
    expect(done.status).toBe('done')
    const removed = (await (await call('DELETE', `/api/jobs/${first.id}`)).json()) as J
    expect(removed.removed).toBe(true)
    expect(store.jobs.has(first.id)).toBe(false)
    expect((await call('GET', `/api/jobs/${first.id}`)).status).toBe(404)
  })

  test('the history survives a restart; a job that was running is marked interrupted', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'p.png', await photo(100, 100))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp' } })).json()) as J
    await waitFor(call, created.id)
    const stuck = store.jobs.get(created.id)!
    stuck.status = 'running'
    await store.saveNow()
    const { Store } = await import('../server/queue')
    const again = new Store(store.dir)
    await again.load()
    expect(again.jobs.get(created.id)!.status).toBe('failed')
    expect(again.jobs.get(created.id)!.errorCode).toBe('interrupted')
  })

  test('a cancelled job can be retried; the old entry is replaced and the retry finishes', async () => {
    const { call, store } = makeApp({ concurrency: 1 })
    const a = await upload(call, 'a.png', await photo(900, 700))
    const b = await upload(call, 'b.png', await photo(300, 200))
    await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [a], settings: { format: 'avif', quality: 60 } })
    const second = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [b], settings: { format: 'webp' }, batch: 'x' })).json()) as J
    await call('DELETE', `/api/jobs/${second.id}`)
    expect((await waitFor(call, second.id)).status).toBe('cancelled')
    const res = await call('POST', `/api/jobs/${second.id}/retry`)
    expect(res.status).toBe(201)
    const again = (await res.json()) as J
    expect(again.id).not.toBe(second.id)
    expect(again).toMatchObject({ tool: 'compress-image', batch: 'x', settings: { format: 'webp' } })
    expect(store.jobs.has(second.id)).toBe(false)
    const done = await waitFor(call, again.id)
    expect(done.status).toBe('done')
    expect(done.result.name).toBe('b.webp')
  })

  test('only a failed or cancelled job can be retried', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'p.png', await photo(100, 100))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp' } })).json()) as J
    await waitFor(call, created.id)
    const res = await call('POST', `/api/jobs/${created.id}/retry`)
    expect(res.status).toBe(400)
    expect(((await res.json()) as J).code).toBe('bad_state')
    expect((await call('POST', '/api/jobs/nope/retry')).status).toBe(404)
  })

  test('after a restart the files of failed jobs are kept for a retry and half-sent uploads are swept', async () => {
    const { call, store } = makeApp()
    const bad = await upload(call, 'x.png', new TextEncoder().encode('not a picture'))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [bad], settings: {} })).json()) as J
    expect((await waitFor(call, created.id)).status).toBe('failed')
    const half = (await (await call('POST', '/api/uploads', { name: 'half.png', size: 1000 })).json()) as J
    await call('PUT', `/api/uploads/${half.id}?offset=0`, undefined, new Uint8Array(100))
    await store.saveNow()
    const { Store } = await import('../server/queue')
    const again = new Store(store.dir)
    await again.load()
    expect(again.uploads.has(bad)).toBe(true)
    expect(again.uploads.has(half.id)).toBe(false)
    expect(existsSync(join(store.dir, 'uploads', half.id))).toBe(false)
    expect(existsSync(join(store.dir, 'uploads', bad, 'x.png'))).toBe(true)
    expect(again.retry(created.id).tool).toBe('compress-image')
  })

  test('the result range endpoint hands out a piece of the file', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'p.png', await photo(300, 200))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp' } })).json()) as J
    const job = await waitFor(call, created.id)
    const whole = Buffer.from(await (await call('GET', `/api/jobs/${job.id}/result`)).arrayBuffer())
    const part = await call('GET', `/api/jobs/${job.id}/result/range?offset=10&length=100`)
    expect(part.headers.get('x-file-size')).toBe(String(whole.length))
    expect(Buffer.from(await part.arrayBuffer()).equals(whole.subarray(10, 110))).toBe(true)
  })
})

describe.skipIf(!ffmpegRuns)('convert a video (needs the bundled ffmpeg, Linux x86_64)', () => {
  test('mp4 becomes webm with live progress, and the result plays', async () => {
    const { call, store } = makeApp()
    const dir = store.dir
    const source = join(dir, 'src.mp4')
    sampleVideo(source, 3)
    const bytes = new Uint8Array(readFileSync(source))
    const id = await upload(call, 'clip.mp4', bytes)
    const created = (await (await call('POST', '/api/jobs', { tool: 'convert-video', uploadIds: [id], settings: { format: 'webm', quality: 'small' } })).json()) as J
    const fractions: number[] = []
    const stop = store.subscribe((job) => { if (job.id === created.id && job.progress != null) fractions.push(job.progress) })
    const job = await waitFor(call, created.id)
    stop()
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('clip.webm')
    expect(job.result.details).toMatchObject({ format: 'webm', width: 320, height: 240 })
    expect(fractions.at(0)).toBe(0)
    expect(fractions.at(-1)).toBe(1)
    expect(fractions.every((v, i) => i === 0 || v >= fractions[i - 1])).toBe(true)
    const out = new Uint8Array(await (await call('GET', `/api/jobs/${job.id}/result`)).arrayBuffer())
    expect(String.fromCharCode(...out.subarray(0, 4))).toBe('\u001aEß£') // EBML header of Matroska/WebM
  })

  test('every output container works', async () => {
    const { call, store } = makeApp()
    const source = join(store.dir, 'src.mp4')
    sampleVideo(source, 1)
    const bytes = new Uint8Array(readFileSync(source))
    for (const format of ['mp4', 'mov', 'mkv', 'avi', 'webm']) {
      const id = await upload(call, 'v.mp4', bytes)
      const created = (await (await call('POST', '/api/jobs', { tool: 'convert-video', uploadIds: [id], settings: { format, quality: 'small' } })).json()) as J
      const job = await waitFor(call, created.id)
      expect([format, job.status, job.error ?? '']).toEqual([format, 'done', ''])
      expect(job.result.name.endsWith(`.${format}`)).toBe(true)
    }
  })

  test('a file that is not a video fails, and a running conversion can be cancelled', async () => {
    const { call, store } = makeApp()
    const bad = await upload(call, 'x.mp4', new TextEncoder().encode('not a video at all'))
    const failed = await waitFor(call, ((await (await call('POST', '/api/jobs', { tool: 'convert-video', uploadIds: [bad], settings: {} })).json()) as J).id)
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('no video stream')

    const source = join(store.dir, 'long.mp4')
    sampleVideo(source, 60, '1280x720')
    const id = await upload(call, 'long.mp4', new Uint8Array(readFileSync(source)))
    const created = (await (await call('POST', '/api/jobs', { tool: 'convert-video', uploadIds: [id], settings: { format: 'webm', quality: 'high' } })).json()) as J
    for (let i = 0; i < 100 && store.jobs.get(created.id)!.status !== 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 50))
    await new Promise((resolve) => setTimeout(resolve, 500))
    await call('DELETE', `/api/jobs/${created.id}`)
    const job = await waitFor(call, created.id)
    expect(job.status).toBe('cancelled')
    expect(existsSync(join(store.dir, 'outputs', created.id))).toBe(false) // no half-written file is left behind
  }, 60_000)
})

describe('a repeated request', () => {
  test('with the same requestId gets the answer of the first one and makes no second job', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'p.png', await photo(60, 60))
    const body = { tool: 'compress-image', uploadIds: [id], settings: {}, requestId: 'abc-1' }
    const first = (await (await call('POST', '/api/jobs', body)).json()) as J
    const again = (await (await call('POST', '/api/jobs', body)).json()) as J
    expect(again.id).toBe(first.id)
    expect(store.jobs.size).toBe(1)
    const other = await call('POST', '/api/jobs', { ...body, requestId: 'abc-2' })
    expect(other.status).toBe(201)
  })
  test('a batch and a retry are answered once as well', async () => {
    const { call, store } = makeApp()
    const a = await upload(call, 'a.png', await photo(40, 40))
    const b = await upload(call, 'b.png', await photo(40, 40))
    const body = { tool: 'compress-image', uploadIds: [a, b], settings: {}, requestId: 'batch-1' }
    const first = (await (await call('POST', '/api/batches', body)).json()) as J
    const again = (await (await call('POST', '/api/batches', body)).json()) as J
    expect(again.batch).toBe(first.batch)
    expect(again.jobs.map((j: J) => j.id)).toEqual(first.jobs.map((j: J) => j.id))
    expect(store.jobs.size).toBe(2)
    const bad = await upload(call, 'x.png', new TextEncoder().encode('nope'))
    const failing = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [bad], settings: {} })).json()) as J
    await waitFor(call, failing.id)
    const r1 = (await (await call('POST', `/api/jobs/${failing.id}/retry`, { requestId: 'r-1' })).json()) as J
    const r2 = (await (await call('POST', `/api/jobs/${failing.id}/retry`, { requestId: 'r-1' })).json()) as J
    expect(r2.id).toBe(r1.id)
  })
})

describe('sample files', () => {
  test('the samples are made on first request, listed with their kinds, and served', async () => {
    const { call } = makeApp()
    const first = (await (await call('GET', '/api/samples')).json()) as { samples: { name: string; size: number; kind: string }[] }
    const names = first.samples.map((s) => s.name)
    for (const name of ['sample-photo-1.png', 'sample-photo-2.jpg', 'sample-photo-3.png', 'sample-a.pdf', 'sample-b.pdf']) expect(names).toContain(name)
    expect(first.samples.filter((s) => s.kind === 'image')).toHaveLength(3)
    expect(first.samples.filter((s) => s.kind === 'pdf')).toHaveLength(2)
    if (ffmpegRuns) expect(names).toContain('sample-clip.mp4')
    for (const sample of first.samples) expect(sample.size).toBeGreaterThan(100)
    // the second request lists the same files without making them again
    const second = (await (await call('GET', '/api/samples')).json()) as typeof first
    expect(second.samples).toEqual(first.samples)
    const pdfBytes = new Uint8Array(await (await call('GET', '/api/samples/sample-b.pdf')).arrayBuffer())
    expect((await PDFDocument.load(pdfBytes)).getPageCount()).toBe(3)
    const png = await (await call('GET', '/api/samples/sample-photo-1.png')).arrayBuffer()
    expect((await sharp(Buffer.from(png)).metadata()).width).toBe(640)
    expect((await call('GET', '/api/samples/state.json')).status).toBe(404)
    expect((await call('GET', '/api/samples/..%2Fstate.json')).status).toBe(404)
  })
})
