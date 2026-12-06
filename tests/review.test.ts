import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFContentStream, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import sharp from 'sharp'
import { MAX_SELECTED_PAGES, parsePageRanges, parseTime, safeName } from '../server/formats'
import { imagesToPdfSettings, settingsFor } from '../server/settings'
import { Store } from '../server/queue'
import { makeApp, photo, upload } from './helpers'

// Behaviour that an independent review found no test would notice if it broke: each test below fails when the line it
// guards is changed (checked by changing the code, one line at a time).

type J = Record<string, any>
type Call = ReturnType<typeof makeApp>['call']

async function waitFor(call: Call, id: string): Promise<J> {
  for (let i = 0; i < 600; i++) {
    const job = (await (await call('GET', `/api/jobs/${id}`)).json()) as J
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('job did not finish')
}

async function run(call: Call, tool: string, ids: string[], settings: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/jobs', { tool, uploadIds: ids, settings })
  const body = (await res.json()) as J
  if (res.status !== 201) return { refused: body, status: res.status }
  return { job: await waitFor(call, body.id) }
}

async function result(call: Call, job: J) {
  return new Uint8Array(await (await call('GET', `/api/jobs/${job.id}/result`)).arrayBuffer())
}

/** A PDF whose pages have the given widths, so the order of the pages can be read back from their sizes. */
async function sizedPdf(widths: number[]) {
  const doc = await PDFDocument.create()
  for (const width of widths) doc.addPage([width, 200])
  return new Uint8Array(await doc.save())
}

const widthsOf = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPages().map((page) => Math.round(page.getWidth()))

/** The page numbers drawn by number-pdf: text and position of each label (8 pt Helvetica). */
async function labelsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes)
  const found: { text: string; x: number; y: number }[] = []
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    let stream = ''
    if (object instanceof PDFRawStream) stream = Buffer.from(decodePDFRawStream(object).decode()).toString('latin1')
    else if (object instanceof PDFContentStream) stream = Buffer.from((object as any).getUnencodedContents()).toString('latin1')
    const match = stream.match(/ 8 Tf\n[^\n]*\n1 0 0 1 ([\d.]+) ([\d.]+) Tm\n<([0-9A-Fa-f]+)> Tj/)
    if (match) found.push({ x: Number(match[1]), y: Number(match[2]), text: Buffer.from(match[3], 'hex').toString('latin1') })
  }
  return found
}

describe('page and time parsing at the edges', () => {
  test('a single page equal to the last page is valid; one past it is not', () => {
    expect(parsePageRanges('6', 6)).toEqual([5])
    expect(parsePageRanges('5-6', 6)).toEqual([4, 5])
    expect(() => parsePageRanges('7', 6)).toThrow()
    expect(() => parsePageRanges('0', 6)).toThrow()
  })
  test('zero seconds is a time', () => {
    expect(parseTime(0)).toBe(0)
    expect(parseTime('0')).toBe(0)
    expect(parseTime('0:00')).toBe(0)
  })
})

describe('settings at their limits', () => {
  test('quality 1 and 100 are accepted, 0 and 101 are refused', () => {
    expect(settingsFor('compress-image', { quality: 1 })).toMatchObject({ quality: 1 })
    expect(settingsFor('compress-image', { quality: 100 })).toMatchObject({ quality: 100 })
    expect(() => settingsFor('compress-image', { quality: 0 })).toThrow('between 1 and 100')
    expect(() => settingsFor('compress-image', { quality: 101 })).toThrow('between 1 and 100')
  })
  test('a GIF may last 30 seconds, not 31, and not 0', () => {
    expect(settingsFor('video-to-gif', { duration: 30 })).toMatchObject({ duration: 30 })
    expect(() => settingsFor('video-to-gif', { duration: 31 })).toThrow('at most 30')
    expect(() => settingsFor('video-to-gif', { duration: 0 })).toThrow()
  })
  test('the page size defaults to the size of the pictures', () => {
    expect(imagesToPdfSettings({})).toEqual({ pageSize: 'fit' })
  })
})

describe('PDF tools keep order and honour their settings', () => {
  test('merge: pages come out in the order the files were given', async () => {
    const { call } = makeApp()
    const a = await upload(call, 'a.pdf', await sizedPdf([300, 310]))
    const b = await upload(call, 'b.pdf', await sizedPdf([400]))
    const { job } = await run(call, 'merge-pdf', [b, a])
    expect(await widthsOf(await result(call, job!))).toEqual([400, 300, 310])
  })

  test('split: pages come out in the order written, and a repeat is kept', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'a.pdf', await sizedPdf([300, 310, 320]))
    const { job } = await run(call, 'split-pdf', [id], { ranges: '3,1,3' })
    expect(await widthsOf(await result(call, job!))).toEqual([320, 300, 320])
  })

  test('number: the first number, the total and the corner are all used', async () => {
    const { call } = makeApp()
    const make = async (settings: Record<string, unknown>) => {
      const id = await upload(call, 'a.pdf', await sizedPdf([300, 300]))
      const { job } = await run(call, 'number-pdf', [id], settings)
      return labelsOf(await result(call, job!))
    }
    const right = await make({ position: 'bottom-right', start: 10, withTotal: true })
    expect(right.map((l) => l.text).sort()).toEqual(['10 of 11', '11 of 11'])
    const left = await make({ position: 'bottom-left', start: 1 })
    expect(left.map((l) => l.text).sort()).toEqual(['1', '2'])
    expect(left[0].x).toBeLessThan(100)
    expect(right[0].x).toBeGreaterThan(200)
    const top = await make({ position: 'top-center' })
    expect(top[0].y).toBeGreaterThan(150)
    expect(right[0].y).toBeLessThan(50)
  })
})

describe('images to PDF', () => {
  test('a square picture on A4 gets a portrait page; a wide one a landscape page', async () => {
    const { call } = makeApp()
    const square = await upload(call, 'sq.png', await photo(200, 200))
    const wide = await upload(call, 'wide.png', await photo(300, 100))
    const a = (await run(call, 'images-to-pdf', [square], { pageSize: 'a4' })).job!
    const [pageA] = (await PDFDocument.load(await result(call, a))).getPages()
    expect(pageA.getHeight()).toBeGreaterThanOrEqual(pageA.getWidth())
    const b = (await run(call, 'images-to-pdf', [wide], { pageSize: 'a4' })).job!
    const [pageB] = (await PDFDocument.load(await result(call, b))).getPages()
    expect(pageB.getWidth()).toBeGreaterThan(pageB.getHeight())
  })
})

describe('image quality settings are used', () => {
  test('a lower JPEG quality gives a smaller file than a higher one', async () => {
    const { call } = makeApp()
    const input = await photo(400, 300, 'jpeg')
    const sizeAt = async (quality: number) => {
      const id = await upload(call, 'p.jpg', input)
      return (await run(call, 'compress-image', [id], { format: 'jpeg', quality })).job!.result.size as number
    }
    const low = await sizeAt(20)
    const high = await sizeAt(95)
    expect(low).toBeLessThan(high)
  })

  test('the output is never bigger than the input: a picture that is already tight is handed back as it was', async () => {
    const { call } = makeApp()
    const tight = new Uint8Array(await sharp(await photo(300, 200)).jpeg({ quality: 3 }).toBuffer())
    const id = await upload(call, 'tight.jpg', tight)
    const { job } = await run(call, 'compress-image', [id], { format: 'same', quality: 95 })
    expect(job!.status).toBe('done')
    expect(job!.result.size).toBe(tight.length)
    expect(Buffer.from(await result(call, job!)).equals(Buffer.from(tight))).toBe(true)
  })

  test('a target size is reached with the best quality that fits, not with a poor one', async () => {
    const { call } = makeApp()
    const input = await photo(640, 480, 'jpeg')
    const id = await upload(call, 'p.jpg', input)
    const { job } = await run(call, 'compress-image', [id], { format: 'jpeg', mode: 'targetSize', targetSizeKb: Math.round(input.length / 1024 / 2) })
    expect(job!.status).toBe('done')
    expect(job!.result.size).toBeLessThanOrEqual(Math.round(input.length / 2) + 1024)
    expect(job!.result.details.quality).toBeGreaterThan(40)
  })
})

describe('uploads and jobs: limits and clean-up', () => {
  test('a negative offset and a piece past the end are refused; an empty file is complete at once', async () => {
    const { call, store } = makeApp()
    const info = (await (await call('POST', '/api/uploads', { name: 'a.bin', size: 10 })).json()) as J
    expect((await call('PUT', `/api/uploads/${info.id}?offset=-1`, undefined, new Uint8Array(5))).status).toBe(400)
    expect((await call('PUT', `/api/uploads/${info.id}?offset=8`, undefined, new Uint8Array(5))).status).toBe(400)
    expect(store.uploads.get(info.id)!.received).toBe(0)
    const empty = (await (await call('POST', '/api/uploads', { name: 'e.png', size: 0 })).json()) as J
    expect(empty.complete ?? store.uploads.get(empty.id)!.complete).toBe(true)
  })

  test('a piece over 16 MiB is refused', async () => {
    const { call } = makeApp()
    const size = 16 * 1024 * 1024 + 1
    const info = (await (await call('POST', '/api/uploads', { name: 'big.bin', size })).json()) as J
    const res = await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, new Uint8Array(size))
    expect(res.status).toBe(400)
    expect(((await res.json()) as J).code ?? 'bad_chunk').toBe('bad_chunk')
  })

  test('a preview of a picture over 32 MiB is refused with a reason', async () => {
    const { call } = makeApp()
    const res = await call('POST', '/api/preview', undefined, new Uint8Array(32 * 1024 * 1024 + 1))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(await res.json())).toContain('too large')
  })

  test('a half-uploaded file cannot start a job', async () => {
    const { call } = makeApp()
    const bytes = await photo(100, 100)
    const info = (await (await call('POST', '/api/uploads', { name: 'p.png', size: bytes.length })).json()) as J
    await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, bytes.subarray(0, 10))
    const res = await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [info.id] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as J).error).toContain('not finished uploading')
  })

  test('a failed picture job leaves no output folder behind', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'fake.png', new TextEncoder().encode('not a picture'))
    const { job } = await run(call, 'compress-image', [id])
    expect(job!.status).toBe('failed')
    expect(existsSync(join(store.dir, 'outputs', job!.id))).toBe(false)
  })

  test('removing one job keeps the file another job is still waiting to use', async () => {
    const { store, call } = makeApp({ concurrency: 1 })
    const id = await upload(call, 'p.png', await photo(120, 120))
    const settings = settingsFor('compress-image', { format: 'webp' })
    const first = store.add({ tool: 'compress-image', uploadIds: [id], settings })
    const second = store.add({ tool: 'compress-image', uploadIds: [id], settings })
    await store.remove(first.id)
    await store.idle()
    expect(store.jobs.get(second.id)!.status).toBe('done')
  })

  test('after a restart a job that was still waiting is marked interrupted, not left waiting forever', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'p.png', await photo(100, 100))
    const created = (await (await call('POST', '/api/jobs', { tool: 'compress-image', uploadIds: [id], settings: { format: 'webp' } })).json()) as J
    await waitFor(call, created.id)
    store.jobs.get(created.id)!.status = 'queued'
    await store.saveNow()
    const again = new Store(store.dir)
    await again.load()
    expect(again.jobs.get(created.id)!.status).toBe('failed')
    expect(again.jobs.get(created.id)!.errorCode).toBe('interrupted')
  })

  test('a failed job shows no progress that looks finished', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'fake.png', new TextEncoder().encode('not a picture'))
    const { job } = await run(call, 'compress-image', [id])
    expect(job!.status).toBe('failed')
    expect(job!.progress ?? 0).toBeLessThan(1)
  })
})

describe('file names', () => {
  test('a name in any language, with an emoji, converts and is offered under its own name', async () => {
    const { call } = makeApp()
    const id = await upload(call, '日本語 😀.png', await photo(100, 100))
    const { job } = await run(call, 'compress-image', [id], { format: 'webp' })
    expect(job!.status).toBe('done')
    expect(job!.result.name).toBe('日本語 😀.webp')
    const response = await call('GET', `/api/jobs/${job!.id}/result`)
    expect(decodeURIComponent(response.headers.get('content-disposition') ?? '')).toContain('日本語 😀.webp')
  })

  test('a very long name is cut in the middle, the extension stays, and the file still converts', async () => {
    const { call } = makeApp()
    const id = await upload(call, `${'x'.repeat(300)}.png`, await photo(100, 100))
    const { job } = await run(call, 'compress-image', [id], { format: 'webp' })
    expect(job!.status).toBe('done')
    expect(job!.result.name.endsWith('.webp')).toBe(true)
    expect(job!.result.name.length).toBeLessThanOrEqual(130)
  })

  test('a long name in Chinese stays under the 255 bytes file systems allow', () => {
    const cut = safeName(`${'汉'.repeat(200)}.png`)
    expect(cut.endsWith('.png')).toBe(true)
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200)
    expect(safeName('../../etc/passwd')).toBe('passwd')
    expect(safeName('')).toBe('file')
  })
})

describe('hostile or broken input is stopped early, and nothing private leaks', () => {
  test('the pages a split asks for are capped', () => {
    expect(() => parsePageRanges('1-3000,1-3000', 3000)).toThrow(`more than ${MAX_SELECTED_PAGES}`)
    expect(parsePageRanges('1-3000', 3000)).toHaveLength(3000)
  })

  test('an upload cannot announce more than 8 GB, and a piece cannot start at a fraction or a word', async () => {
    const { call } = makeApp()
    const huge = await call('POST', '/api/uploads', { name: 'a.bin', size: 2 ** 40 })
    expect(huge.status).toBe(400)
    const info = (await (await call('POST', '/api/uploads', { name: 'a.bin', size: 10 })).json()) as J
    for (const offset of ['abc', '1.5']) expect((await call('PUT', `/api/uploads/${info.id}?offset=${offset}`, undefined, new Uint8Array(2))).status).toBe(400)
  })

  test('a file is complete only when every byte has been written, not when the last piece arrived', async () => {
    const { call, store } = makeApp()
    const info = (await (await call('POST', '/api/uploads', { name: 'a.bin', size: 30 })).json()) as J
    await call('PUT', `/api/uploads/${info.id}?offset=20`, undefined, new Uint8Array(10))
    expect(store.uploads.get(info.id)).toMatchObject({ received: 10, complete: false })
    await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, new Uint8Array(10))
    await call('PUT', `/api/uploads/${info.id}?offset=5`, undefined, new Uint8Array(10))
    expect(store.uploads.get(info.id)).toMatchObject({ received: 25, complete: false })
    await call('PUT', `/api/uploads/${info.id}?offset=15`, undefined, new Uint8Array(10))
    expect(store.uploads.get(info.id)).toMatchObject({ received: 30, complete: true })
  })

  test('a body that says up front it is too big is refused before it is read', async () => {
    const { handle } = makeApp()
    const info = (await (await handle(new Request('http://acde.local/api/uploads', { method: 'POST', body: JSON.stringify({ name: 'a.bin', size: 20_000_000 }) }))).json()) as J
    const res = await handle(new Request(`http://acde.local/api/uploads/${info.id}?offset=0`, { method: 'PUT', headers: { 'content-length': String(17 * 1024 * 1024) }, body: new Uint8Array(4) }))
    expect(res.status).toBe(400)
  })

  test('an unexpected error does not show the folder it happened in', async () => {
    const { call, store } = makeApp()
    const info = (await (await call('POST', '/api/uploads', { name: 'a.png', size: 10 })).json()) as J
    rmSync(join(store.dir, 'uploads', info.id), { recursive: true, force: true })
    const res = await call('PUT', `/api/uploads/${info.id}?offset=0`, undefined, new Uint8Array(5))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain(store.dir)
  })

  test('a result is sent with nosniff', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'p.png', await photo(60, 60))
    const { job } = await run(call, 'compress-image', [id], { format: 'webp' })
    expect((await call('GET', `/api/jobs/${job!.id}/result`)).headers.get('x-content-type-options')).toBe('nosniff')
  })
})

describe('what a crash leaves behind', () => {
  test('a state file that cannot be read is kept, not replaced by an empty history', async () => {
    const { store } = makeApp()
    writeFileSync(join(store.dir, 'state.json'), '{"jobs":[{"id":"x"')
    const again = new Store(store.dir)
    await again.load()
    expect(again.jobs.size).toBe(0)
    const copies = readdirSync(store.dir).filter((name) => name.startsWith('state.damaged-'))
    expect(copies).toHaveLength(1)
    expect(readFileSync(join(store.dir, copies[0]), 'utf8')).toBe('{"jobs":[{"id":"x"')
  })

  test('a result folder without a finished job is removed at start', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'p.png', await photo(60, 60))
    const { job } = await run(call, 'compress-image', [id], { format: 'webp' })
    mkdirSync(join(store.dir, 'outputs', 'half-written'), { recursive: true })
    writeFileSync(join(store.dir, 'outputs', 'half-written', 'x.webm'), 'partial')
    await store.saveNow()
    const again = new Store(store.dir)
    await again.load()
    expect(existsSync(join(store.dir, 'outputs', 'half-written'))).toBe(false)
    expect(existsSync(join(store.dir, 'outputs', job!.id))).toBe(true)
  })
})
