import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { audioArgs, formatClock, gifFilter, pageLabel, parsePageRanges, parseTime } from '../server/formats'
import { ffmpegRuns, makeApp, pdf, photo, sampleVideo, upload } from './helpers'

type J = Record<string, any>

async function waitFor(call: ReturnType<typeof makeApp>['call'], id: string): Promise<J> {
  for (let i = 0; i < 1200; i++) {
    const job = (await (await call('GET', `/api/jobs/${id}`)).json()) as J
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('job did not finish')
}

async function run(call: ReturnType<typeof makeApp>['call'], tool: string, ids: string[], settings: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/jobs', { tool, uploadIds: ids, settings })
  const body = (await res.json()) as J
  if (res.status !== 201) return { refused: body }
  return { job: await waitFor(call, body.id) }
}

describe('parseTime', () => {
  test('seconds, clock style and decimals', () => {
    expect(parseTime('90')).toBe(90)
    expect(parseTime('1:30')).toBe(90)
    expect(parseTime('01:02:03.5')).toBe(3723.5)
    expect(parseTime('2,5')).toBe(2.5)
    expect(parseTime(12)).toBe(12)
  })
  test('anything else is not a time', () => {
    for (const bad of ['', 'abc', '1:2:3:4', '-5', '1:x', null, undefined, {}]) expect(parseTime(bad)).toBeNull()
  })
  test('formatClock', () => {
    expect(formatClock(5)).toBe('0:05')
    expect(formatClock(75)).toBe('1:15')
    expect(formatClock(3723)).toBe('1:02:03')
  })
})

describe('parsePageRanges', () => {
  test('pages, ranges, open ends and order are kept', () => {
    expect(parsePageRanges('1-3,5', 6)).toEqual([0, 1, 2, 4])
    expect(parsePageRanges('5, 1', 6)).toEqual([4, 0])
    expect(parsePageRanges('4-', 6)).toEqual([3, 4, 5])
    expect(parsePageRanges('-2', 6)).toEqual([0, 1])
    expect(parsePageRanges('2,2', 3)).toEqual([1, 1])
  })
  test('mistakes come with a sentence a person can act on', () => {
    expect(() => parsePageRanges('7', 5)).toThrow('The PDF has 5 pages; 7 is past the end.')
    expect(() => parsePageRanges('3-1', 5)).toThrow('runs backwards')
    expect(() => parsePageRanges('a', 5)).toThrow('not a page')
    expect(() => parsePageRanges('0', 5)).toThrow('counted from 1')
    expect(() => parsePageRanges('  ', 5)).toThrow('Say which pages')
  })
  test('page labels', () => {
    expect(pageLabel(3, 12, false)).toBe('3')
    expect(pageLabel(3, 12, true)).toBe('3 of 12')
  })
})

describe('ffmpeg arguments', () => {
  test('gif filter keeps the width and frame rate', () => {
    expect(gifFilter(480, 12)).toContain('fps=12,scale=480:-2')
    expect(gifFilter(480, 12)).toContain('palettegen')
  })
  test('audio formats map to their encoders', () => {
    expect(audioArgs('mp3', 'high')).toEqual(['-c:a', 'libmp3lame', '-b:a', '256k'])
    expect(audioArgs('m4a', 'small')).toContain('aac')
    expect(audioArgs('ogg', 'balanced')).toContain('libopus')
    expect(audioArgs('wav', 'high')).toEqual(['-c:a', 'pcm_s16le'])
  })
})

describe('split a PDF', () => {
  test('keeps the pages named, in that order', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'book.pdf', await pdf(6))
    const { job } = await run(call, 'split-pdf', [id], { ranges: '5,1-2' })
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('book-pages-5_1-2.pdf')
    expect(job.result.details).toMatchObject({ pages: 3, sourcePages: 6 })
    const out = await PDFDocument.load(await Bun.file(store.outputPath(job)!).arrayBuffer())
    expect(out.getPageCount()).toBe(3)
  })
  test('a page past the end fails the job with the page count; no ranges is refused', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'short.pdf', await pdf(2))
    const { job } = await run(call, 'split-pdf', [id], { ranges: '3' })
    expect(job.status).toBe('failed')
    expect(job.error).toContain('The PDF has 2 pages; 3 is past the end.')
    const refused = await run(call, 'split-pdf', [id], {})
    expect(refused.refused.error).toContain('ranges is required')
  })
  test('a file that is not a PDF is refused when the job is made', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'p.png', await photo(40, 40))
    expect((await run(call, 'split-pdf', [id], { ranges: '1' })).refused.error).toContain('needs a PDF')
  })
})

describe('number the pages of a PDF', () => {
  test('keeps every page and adds text to each', async () => {
    const { call, store } = makeApp()
    const id = await upload(call, 'doc.pdf', await pdf(3))
    const { job } = await run(call, 'number-pdf', [id], { position: 'bottom-right', start: 5, withTotal: true })
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('doc-numbered.pdf')
    expect(job.result.details).toMatchObject({ pages: 3, firstNumber: 5 })
    const bytes = new Uint8Array(await Bun.file(store.outputPath(job)!).arrayBuffer())
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(3)
    // the label font was added to the file, and the pages now carry more content than the plain originals
    const fonts = doc.context.enumerateIndirectObjects().map(([, object]) => String(object)).filter((text) => text.includes('/BaseFont /Helvetica'))
    expect(fonts.length).toBeGreaterThan(0)
    expect(bytes.length).toBeGreaterThan((await pdf(3)).length)
  })
  test('a bad position is refused', async () => {
    const { call } = makeApp()
    const id = await upload(call, 'doc.pdf', await pdf(1))
    expect((await run(call, 'number-pdf', [id], { position: 'middle' })).refused.error).toContain('position must be one of')
  })
})

describe('pictures to a PDF', () => {
  test('one page per picture in the given order, shaped to the picture or to A4', async () => {
    const { call, store } = makeApp()
    const a = await upload(call, 'wide.png', await photo(400, 200))
    const b = await upload(call, 'tall.jpg', await photo(200, 400, 'jpeg'))
    const fit = (await run(call, 'images-to-pdf', [a, b], { pageSize: 'fit' })).job
    expect(fit.status).toBe('done')
    expect(fit.result.details.pages).toBe(2)
    const doc = await PDFDocument.load(await Bun.file(store.outputPath(fit)!).arrayBuffer())
    expect(doc.getPage(0).getSize()).toEqual({ width: 400, height: 200 })
    expect(doc.getPage(1).getSize()).toEqual({ width: 200, height: 400 })
    const c = await upload(call, 'wide2.png', await photo(400, 200))
    const a4 = (await run(call, 'images-to-pdf', [c], { pageSize: 'a4' })).job
    const a4doc = await PDFDocument.load(await Bun.file(store.outputPath(a4)!).arrayBuffer())
    const { width, height } = a4doc.getPage(0).getSize()
    expect(Math.round(width)).toBe(842) // a wide picture gets a landscape page
    expect(Math.round(height)).toBe(595)
  })
  test('a broken picture names itself; a very large picture is shrunk', async () => {
    const { call, store } = makeApp()
    const bad = await upload(call, 'bad.png', new TextEncoder().encode('not a picture'))
    const failed = (await run(call, 'images-to-pdf', [bad], {})).job
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('bad.png is not an image')
    const big = await upload(call, 'big.png', new Uint8Array(await sharp({ create: { width: 5000, height: 3000, channels: 3, background: '#a33' } }).png().toBuffer()))
    const done = (await run(call, 'images-to-pdf', [big], {})).job
    expect(done.status).toBe('done')
    const doc = await PDFDocument.load(await Bun.file(store.outputPath(done)!).arrayBuffer())
    expect(doc.getPage(0).getSize().width).toBe(2400)
  })
})

describe('the picture preview', () => {
  test('returns the picture as it would be saved, with both sizes', async () => {
    const { call } = makeApp()
    const original = await photo(800, 600)
    const res = await call('POST', '/api/preview?format=webp&quality=60', undefined, original)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(Number(res.headers.get('x-input-bytes'))).toBe(original.length)
    const body = new Uint8Array(await res.arrayBuffer())
    expect(Number(res.headers.get('x-output-bytes'))).toBe(body.length)
    expect(body.length).toBeLessThan(original.length / 2)
    expect((await sharp(body).metadata()).format).toBe('webp')
  })
  test('settings are checked, a stranger file is refused, nothing is left behind', async () => {
    const { call, store } = makeApp()
    expect((await call('POST', '/api/preview?format=bmp', undefined, await photo(50, 50))).status).toBe(400)
    expect((await call('POST', '/api/preview', undefined, new TextEncoder().encode('hello'))).status).toBe(400)
    expect((await call('POST', '/api/preview')).status).toBe(400)
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(store.dir).filter((entry) => entry.startsWith('preview-'))).toEqual([])
  })
  test('previews queue up and each gets its own answer', async () => {
    const { call } = makeApp()
    const originals = await Promise.all([photo(300, 200), photo(400, 300), photo(500, 400)])
    const answers = await Promise.all(originals.map((bytes) => call('POST', '/api/preview?format=jpeg', undefined, bytes)))
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200])
    expect(answers.map((r) => Number(r.headers.get('x-width')))).toEqual([300, 400, 500])
  })
})

describe.skipIf(!ffmpegRuns)('the video tools (need the bundled ffmpeg, Linux x86_64)', () => {
  const video = async (call: ReturnType<typeof makeApp>['call'], store: ReturnType<typeof makeApp>['store'], seconds = 6) => {
    const path = join(store.dir, 'src.mp4')
    sampleVideo(path, seconds)
    return upload(call, 'src.mp4', new Uint8Array(await Bun.file(path).arrayBuffer()))
  }

  test('trim keeps only the asked part', async () => {
    const { call, store } = makeApp()
    const id = await video(call, store, 6)
    const { job } = await run(call, 'trim-video', [id], { start: '1:00' })
    expect(job.status).toBe('failed')
    expect(job.error).toContain('past the end')
    const id2 = await video(call, store, 6)
    const ok = (await run(call, 'trim-video', [id2], { start: 1, end: '0:04', format: 'webm', quality: 'small' })).job
    expect(ok.status).toBe('done')
    expect(ok.result.name).toBe('src-trimmed.webm')
    expect(ok.result.details.seconds).toBeCloseTo(3, 0)
    const { spawnSync } = await import('node:child_process')
    const { FFMPEG } = await import('../server/convert')
    const banner = spawnSync(FFMPEG, ['-i', store.outputPath(ok)!]).stderr.toString()
    const match = /Duration: 00:00:0?(\d+\.\d+)/.exec(banner)
    expect(Number(match?.[1])).toBeGreaterThan(2.5)
    expect(Number(match?.[1])).toBeLessThan(3.5)
  })

  test('end before start is refused when the job is made', async () => {
    const { call, store } = makeApp()
    const id = await video(call, store, 2)
    expect((await run(call, 'trim-video', [id], { start: 5, end: 2 })).refused.error).toContain('end must be after start')
  })

  test('a GIF is animated, as wide as asked and no longer than asked', async () => {
    const { call, store } = makeApp()
    const id = await video(call, store, 6)
    const { job } = await run(call, 'video-to-gif', [id], { start: 1, duration: 2, width: 160, fps: 8 })
    expect(job.status).toBe('done')
    expect(job.result.name).toBe('src.gif')
    const meta = await sharp(store.outputPath(job)!, { animated: true }).metadata()
    expect(meta.format).toBe('gif')
    expect(meta.width).toBe(160)
    expect(meta.pages).toBeGreaterThanOrEqual(14)
    expect(meta.pages).toBeLessThanOrEqual(18)
    expect((await run(call, 'video-to-gif', [id], { duration: 60 })).refused.error).toContain('at most 30 seconds')
  })

  test('audio comes out in every format, and a silent video says so', async () => {
    const { call, store } = makeApp()
    for (const [format, mime] of [['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['ogg', 'audio/ogg'], ['wav', 'audio/wav']] as const) {
      // a finished job deletes its input, so each format gets its own upload
      const { job } = await run(call, 'extract-audio', [await video(call, store, 3)], { format })
      expect(job.status).toBe('done')
      expect(job.result.name).toBe(`src.${format}`)
      expect(job.result.mime).toBe(mime)
      expect(job.result.size).toBeGreaterThan(1000)
    }
    const { spawnSync } = await import('node:child_process')
    const { FFMPEG } = await import('../server/convert')
    const silent = join(store.dir, 'silent.mp4')
    spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc2=duration=1:size=160x120:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silent])
    const silentId = await upload(call, 'silent.mp4', new Uint8Array(await Bun.file(silent).arrayBuffer()))
    const result = (await run(call, 'extract-audio', [silentId], {})).job
    expect(result.status).toBe('failed')
    expect(result.error).toBe('This video has no sound track to extract.')
  })
})
