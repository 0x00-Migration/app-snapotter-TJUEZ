// The three converters. Each reads input files from disk and writes one output file.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import sharp from 'sharp'
import {
  type AudioFormat, type ImageFormat, type NumberPosition, type PageSize, type VideoFormat, type VideoQuality,
  audioArgs, formatClock, gifFilter, pageLabel, parseDuration, parsePageRanges, parseProgressLine, parseVideoSize, videoArgs,
} from './formats'

export class JobError extends Error {
  constructor(message: string, readonly code = 'failed') {
    super(message)
  }
}

export type Progress = (fraction: number | null, note?: string) => void

// ---------- images ----------

export interface ImageSettings {
  format: ImageFormat
  mode: 'quality' | 'targetSize'
  quality: number // 1-100
  targetSizeKb?: number
  maxWidth?: number // pixels, 0 or undefined = keep
}

export interface ImageResult {
  format: string
  width: number
  height: number
  inputBytes: number
  outputBytes: number
  quality?: number
  note?: string
}

function encoder(image: sharp.Sharp, format: string, quality: number): sharp.Sharp {
  switch (format) {
    case 'jpeg': return image.jpeg({ quality, mozjpeg: true })
    case 'png': return image.png({ compressionLevel: 9, palette: quality < 100, quality, effort: 7 })
    case 'webp': return image.webp({ quality, effort: 4 })
    case 'avif': return image.avif({ quality, effort: 3 })
    case 'gif': return image.gif({ effort: 7 })
    case 'tiff': return image.tiff({ quality, compression: 'jpeg' })
    default: throw new JobError(`Unsupported output format: ${format}`, 'bad_settings')
  }
}

// The app shares 1 GiB with its page: a picture is decoded in memory, so 100 megapixels (10000 x 10000) is the most it takes.
const MAX_PIXELS = 100_000_000
sharp.cache(false)

/** The sentence for a picture sharp would not open: too big for the memory, or not a picture at all. */
function unreadable(name: string, error: unknown): string {
  const message = (error as Error).message
  if (/pixel limit/i.test(message)) return `${name} has more than ${MAX_PIXELS / 1_000_000} megapixels, which is more than the app can open in its memory.`
  return `${name} is not an image this app can read (${message}).`
}

const LOSSY = new Set(['jpeg', 'webp', 'avif'])

/** Compress an image and, when `format` is not "same", convert it. Animated GIF and WebP stay animated. */
export async function compressImage(inPath: string, outPath: string, settings: ImageSettings): Promise<ImageResult> {
  const inputBytes = (await stat(inPath)).size
  let meta: sharp.Metadata
  try {
    meta = await sharp(inPath, { animated: true, limitInputPixels: MAX_PIXELS }).metadata()
  } catch (error) {
    throw new JobError(unreadable('This file', error), 'bad_input')
  }
  const sourceFormat = meta.format === 'jpg' ? 'jpeg' : (meta.format ?? 'jpeg')
  let format: string = settings.format === 'same' ? sourceFormat : settings.format
  if (format === 'heif') format = 'avif'
  const animated = (meta.pages ?? 1) > 1 && (format === 'gif' || format === 'webp')
  const open = () => {
    let image = sharp(inPath, { animated, limitInputPixels: MAX_PIXELS }).rotate()
    if (settings.maxWidth && meta.width && meta.width > settings.maxWidth) image = image.resize({ width: settings.maxWidth })
    // a flat colour behind transparency when the target cannot hold it
    if (format === 'jpeg') image = image.flatten({ background: '#ffffff' })
    return image
  }

  let buffer: Buffer
  let used: number | undefined
  let note: string | undefined
  if (settings.mode === 'targetSize' && settings.targetSizeKb) {
    const target = settings.targetSizeKb * 1024
    const found = await fitToTarget(open, format, target, meta.width ?? 0)
    buffer = found.buffer
    used = found.quality
    note = found.note
  } else {
    used = LOSSY.has(format) || format === 'png' ? settings.quality : undefined
    buffer = await encoder(open(), format, settings.quality).toBuffer()
  }
  // Never hand back a bigger file when only compressing the same format
  if (settings.format === 'same' && buffer.length >= inputBytes) {
    await writeFile(outPath, await readFile(inPath))
    const kept = sharp(inPath)
    const m = await kept.metadata()
    return { format, width: m.width ?? 0, height: m.height ?? 0, inputBytes, outputBytes: inputBytes, note: 'already as small as it gets; kept the original' }
  }
  await writeFile(outPath, buffer)
  const out = await sharp(buffer, { animated }).metadata()
  const height = animated ? (out.pageHeight ?? out.height ?? 0) : (out.height ?? 0)
  return { format, width: out.width ?? 0, height, inputBytes, outputBytes: buffer.length, quality: used, note }
}

/** Find the best quality under a size budget; shrink the image when even the lowest quality is too big. */
async function fitToTarget(
  open: () => sharp.Sharp, format: string, target: number, width: number,
): Promise<{ buffer: Buffer; quality?: number; note?: string }> {
  if (!LOSSY.has(format) && format !== 'png') {
    const buffer = await encoder(open(), format, 100).toBuffer()
    return { buffer, note: buffer.length > target ? 'this format has no quality knob; choose JPEG, WebP or AVIF to reach the target' : undefined }
  }
  let scale = 1
  for (let attempt = 0; attempt < 6; attempt++) {
    const build = (quality: number) => {
      let image = open()
      if (scale < 1 && width) image = image.resize({ width: Math.max(16, Math.round(width * scale)) })
      return encoder(image, format, quality).toBuffer()
    }
    let low = 1, high = 100
    let best: { buffer: Buffer; quality: number } | null = null
    while (low <= high) {
      const mid = (low + high) >> 1
      const buffer = await build(mid)
      if (buffer.length <= target) { best = { buffer, quality: mid }; low = mid + 1 } else high = mid - 1
    }
    if (best) return { ...best, note: scale < 1 ? `scaled down to ${Math.round(scale * 100)}% to fit` : undefined }
    scale *= 0.75
  }
  const buffer = await encoder(open().resize({ width: 64 }), format, 1).toBuffer()
  return { buffer, quality: 1, note: 'could not reach the target size' }
}

// ---------- PDF ----------

export interface PdfResult { pages: number; inputs: { name: string; pages: number }[]; outputBytes: number }

export async function mergePdfs(inputs: { path: string; name: string }[], outPath: string, progress: Progress): Promise<PdfResult> {
  if (inputs.length < 2) throw new JobError('Choose at least two PDF files to merge.', 'bad_settings')
  const merged = await PDFDocument.create()
  const counts: { name: string; pages: number }[] = []
  for (const [index, input] of inputs.entries()) {
    let doc: PDFDocument
    try {
      doc = await PDFDocument.load(await readFile(input.path))
      // pdf-lib reads lazily: a damaged file often loads and only fails once its pages are touched
      for (const page of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(page)
    } catch (error) {
      const text = String((error as Error).message)
      throw new JobError(
        /encrypt/i.test(text) ? `${input.name} is password protected; unlock it first.` : `${input.name} is not a PDF this app can read.`,
        'bad_input',
      )
    }
    counts.push({ name: input.name, pages: doc.getPageCount() })
    progress((index + 1) / (inputs.length + 1))
  }
  const bytes = await merged.save()
  await writeFile(outPath, bytes)
  return { pages: merged.getPageCount(), inputs: counts, outputBytes: bytes.length }
}

export interface SplitSettings { ranges: string }
export interface NumberSettings { position: NumberPosition; start: number; withTotal: boolean }
export interface ImagesToPdfSettings { pageSize: PageSize }

async function loadPdf(path: string, name: string): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(await readFile(path))
  } catch (error) {
    throw new JobError(
      /encrypt/i.test(String((error as Error).message)) ? `${name} is password protected; unlock it first.` : `${name} is not a PDF this app can read.`,
      'bad_input',
    )
  }
}

/** Keep only the pages named in `ranges` ("1-3,5"), in that order, as a new PDF. */
export async function splitPdf(inPath: string, name: string, outPath: string, settings: SplitSettings, progress: Progress) {
  const source = await loadPdf(inPath, name)
  let indices: number[]
  try {
    indices = parsePageRanges(settings.ranges, source.getPageCount())
  } catch (error) {
    throw new JobError((error as Error).message, 'bad_settings')
  }
  progress(0.2)
  const out = await PDFDocument.create()
  try {
    for (const page of await out.copyPages(source, indices)) out.addPage(page)
  } catch {
    throw new JobError(`${name} is not a PDF this app can read.`, 'bad_input')
  }
  progress(0.8)
  const bytes = await out.save()
  await writeFile(outPath, bytes)
  return { pages: out.getPageCount(), sourcePages: source.getPageCount(), ranges: settings.ranges, inputBytes: (await stat(inPath)).size, outputBytes: bytes.length }
}

/** Write "3" or "3 of 12" on every page at a corner or the middle of an edge. */
export async function numberPdf(inPath: string, name: string, outPath: string, settings: NumberSettings, progress: Progress) {
  const doc = await loadPdf(inPath, name)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const pages = doc.getPages()
  for (const [index, page] of pages.entries()) {
    const { width, height } = page.getSize()
    const size = Math.max(8, Math.min(14, Math.min(width, height) / 45))
    const text = pageLabel(settings.start + index, settings.start + pages.length - 1, settings.withTotal)
    const textWidth = font.widthOfTextAtSize(text, size)
    const margin = Math.max(18, size * 2.2)
    const [vertical, horizontal] = settings.position.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right']
    const x = horizontal === 'left' ? margin : horizontal === 'right' ? width - margin - textWidth : (width - textWidth) / 2
    const y = vertical === 'top' ? height - margin : margin - size / 2
    page.drawText(text, { x, y, size, font, color: rgb(0.2, 0.2, 0.2) })
    progress((index + 1) / (pages.length + 1))
  }
  const bytes = await doc.save()
  await writeFile(outPath, bytes)
  return { pages: pages.length, firstNumber: settings.start, inputBytes: (await stat(inPath)).size, outputBytes: bytes.length }
}

const PAGE_POINTS: Record<Exclude<PageSize, 'fit'>, [number, number]> = { a4: [595.28, 841.89], letter: [612, 792] }

/** One page per picture, in the order given. Pictures are shrunk to at most 2400 px and embedded one at a time to keep memory low. */
export async function imagesToPdf(inputs: { path: string; name: string }[], outPath: string, settings: ImagesToPdfSettings, progress: Progress) {
  if (inputs.length === 0) throw new JobError('Choose at least one picture.', 'bad_settings')
  const doc = await PDFDocument.create()
  for (const [index, input] of inputs.entries()) {
    let bytes: Buffer
    let width: number
    let height: number
    try {
      const { data, info } = await sharp(input.path, { limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 88, mozjpeg: true })
        .toBuffer({ resolveWithObject: true })
      bytes = data
      width = info.width
      height = info.height
    } catch (error) {
      throw new JobError(unreadable(input.name, error), 'bad_input')
    }
    const picture = await doc.embedJpg(bytes)
    if (settings.pageSize === 'fit') {
      doc.addPage([width, height]).drawImage(picture, { x: 0, y: 0, width, height })
    } else {
      const [pw, ph] = PAGE_POINTS[settings.pageSize]
      const [pageW, pageH] = width > height ? [ph, pw] : [pw, ph]
      const margin = 24
      const scale = Math.min((pageW - 2 * margin) / width, (pageH - 2 * margin) / height)
      const w = width * scale
      const h = height * scale
      doc.addPage([pageW, pageH]).drawImage(picture, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h })
    }
    progress((index + 1) / (inputs.length + 1))
  }
  const out = await doc.save()
  await writeFile(outPath, out)
  let inputBytes = 0
  for (const input of inputs) inputBytes += (await stat(input.path)).size
  return { pages: inputs.length, inputs: inputs.map((input) => ({ name: input.name })), inputBytes, outputBytes: out.length }
}

// ---------- video ----------

// In the built package this file is bundled into backend/server.js, so the program sits at bin/ffmpeg next to
// it; run from source (tests), it is one folder up.
export const FFMPEG =
  process.env.SNAPOTTER_FFMPEG ??
  [join(import.meta.dir, 'bin/ffmpeg'), join(import.meta.dir, '../bin/ffmpeg')].find((path) => existsSync(path)) ??
  join(import.meta.dir, 'bin/ffmpeg')

export interface VideoSettings { format: VideoFormat; quality: VideoQuality }
export interface VideoResult { format: string; width?: number; height?: number; seconds?: number; inputBytes: number; outputBytes: number }

export function ffmpegAvailable(path = FFMPEG): boolean {
  return existsSync(path)
}

/** Run ffmpeg and collect stderr; `onStdoutLine` gets the `-progress pipe:1` lines. */
function runFfmpeg(args: string[], signal: AbortSignal | undefined, onStdoutLine?: (line: string) => void, binary = FFMPEG): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!existsSync(binary)) return reject(new JobError('The bundled ffmpeg is missing from this package.', 'missing_program'))
    const child = spawn(binary, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let pending = ''
    child.stdout.on('data', (chunk) => {
      pending += String(chunk)
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) onStdoutLine?.(line)
    })
    child.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-20_000) })
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    child.on('error', (error) => reject(new JobError(`Could not start ffmpeg: ${error.message}`, 'missing_program')))
    child.on('close', (code, sig) => {
      signal?.removeEventListener('abort', abort)
      resolve({ code: code ?? (sig ? 137 : 1), stderr })
    })
  })
}

/** What ffmpeg says about a file (duration, size); `ffmpeg -i` with no output exits 1 but prints the banner. */
export async function probeVideo(path: string, binary = FFMPEG): Promise<{ seconds: number | null; width?: number; height?: number }> {
  const { stderr } = await runFfmpeg(['-i', path], undefined, undefined, binary)
  const size = parseVideoSize(stderr)
  return { seconds: parseDuration(stderr), ...(size ?? {}) }
}

export async function convertVideo(
  inPath: string, outPath: string, settings: VideoSettings, progress: Progress, signal?: AbortSignal, binary = FFMPEG,
): Promise<VideoResult> {
  const inputBytes = (await stat(inPath)).size
  const info = await probeVideo(inPath, binary)
  if (!info.width) throw new JobError('This file has no video stream ffmpeg can read.', 'bad_input')
  progress(0)
  const args = ['-y', '-i', inPath, '-map', '0:v:0', '-map', '0:a:0?', '-progress', 'pipe:1', '-nostats', ...videoArgs(settings.format, settings.quality), outPath]
  const { code, stderr } = await runFfmpeg(args, signal, (line) => {
    const seconds = parseProgressLine(line)
    if (seconds != null) progress(info.seconds ? Math.min(0.99, seconds / info.seconds) : null)
  }, binary)
  if (signal?.aborted) throw new JobError('Cancelled', 'cancelled')
  if (code !== 0) {
    const reason = code === 137 || code === 9 ? 'ffmpeg was stopped, probably for lack of memory' : stderr.trim().split('\n').slice(-3).join(' ')
    throw new JobError(`Video conversion failed: ${reason}`, 'failed')
  }
  progress(1)
  return {
    format: settings.format, width: info.width, height: info.height, seconds: info.seconds ?? undefined,
    inputBytes, outputBytes: (await stat(outPath)).size,
  }
}

// ---------- more video tools ----------

export interface TrimSettings { start: number; end?: number; format: VideoFormat; quality: VideoQuality }
export interface GifSettings { start: number; duration: number; width: number; fps: number }
export interface AudioSettings { format: AudioFormat; quality: VideoQuality }

async function runWithProgress(
  args: string[], total: number | null, progress: Progress, signal: AbortSignal | undefined, binary: string, failure: (stderr: string) => string,
) {
  progress(0)
  // the output path is the last argument; -progress must come before it
  const withProgress = ['-y', ...args.slice(0, -1), '-progress', 'pipe:1', '-nostats', args[args.length - 1]]
  const { code, stderr } = await runFfmpeg(withProgress, signal, (line) => {
    const seconds = parseProgressLine(line)
    if (seconds != null) progress(total ? Math.min(0.99, seconds / total) : null)
  }, binary)
  if (signal?.aborted) throw new JobError('Cancelled', 'cancelled')
  if (code !== 0) {
    if (code === 137 || code === 9) throw new JobError('ffmpeg was stopped, probably for lack of memory', 'failed')
    throw new JobError(failure(stderr), 'failed')
  }
  progress(1)
}

const lastLines = (stderr: string) => stderr.trim().split('\n').slice(-3).join(' ')

/** Cut `start`..`end` out of a video and encode it again, so the cut is exact. */
export async function trimVideo(inPath: string, outPath: string, settings: TrimSettings, progress: Progress, signal?: AbortSignal, binary = FFMPEG) {
  const inputBytes = (await stat(inPath)).size
  const info = await probeVideo(inPath, binary)
  if (!info.width) throw new JobError('This file has no video stream ffmpeg can read.', 'bad_input')
  const length = info.seconds ?? null
  if (length != null && settings.start >= length) throw new JobError(`The video is only ${formatClock(length)} long; the start (${formatClock(settings.start)}) is past the end.`, 'bad_settings')
  const end = settings.end !== undefined && length != null ? Math.min(settings.end, length) : (settings.end ?? length)
  const span = end != null ? end - settings.start : null
  const args = ['-ss', String(settings.start), '-i', inPath, ...(span != null ? ['-t', String(span)] : []), '-map', '0:v:0', '-map', '0:a:0?', ...videoArgs(settings.format, settings.quality), outPath]
  await runWithProgress(args, span, progress, signal, binary, (stderr) => `Trimming failed: ${lastLines(stderr)}`)
  return { format: settings.format, width: info.width, height: info.height, start: settings.start, seconds: span ?? undefined, inputBytes, outputBytes: (await stat(outPath)).size }
}

/** A short animated GIF from a video: from `start`, `duration` seconds, `width` pixels wide, `fps` frames per second. */
export async function videoToGif(inPath: string, outPath: string, settings: GifSettings, progress: Progress, signal?: AbortSignal, binary = FFMPEG) {
  const inputBytes = (await stat(inPath)).size
  const info = await probeVideo(inPath, binary)
  if (!info.width) throw new JobError('This file has no video stream ffmpeg can read.', 'bad_input')
  if (info.seconds != null && settings.start >= info.seconds) throw new JobError(`The video is only ${formatClock(info.seconds)} long; the start (${formatClock(settings.start)}) is past the end.`, 'bad_settings')
  const span = info.seconds != null ? Math.min(settings.duration, info.seconds - settings.start) : settings.duration
  const width = Math.min(settings.width, info.width)
  const args = ['-ss', String(settings.start), '-t', String(span), '-i', inPath, '-map', '0:v:0', '-vf', gifFilter(width, settings.fps), '-loop', '0', outPath]
  await runWithProgress(args, span, progress, signal, binary, (stderr) => `GIF conversion failed: ${lastLines(stderr)}`)
  const out = await sharp(outPath, { animated: true }).metadata()
  return { format: 'gif', width: out.width, height: out.pageHeight ?? out.height, frames: out.pages, seconds: span, inputBytes, outputBytes: (await stat(outPath)).size }
}

/** The sound track of a video as MP3, M4A, Ogg (Opus) or WAV. */
export async function extractAudio(inPath: string, outPath: string, settings: AudioSettings, progress: Progress, signal?: AbortSignal, binary = FFMPEG) {
  const inputBytes = (await stat(inPath)).size
  const info = await probeVideo(inPath, binary)
  const args = ['-i', inPath, '-vn', '-map', '0:a:0', ...audioArgs(settings.format, settings.quality), outPath]
  await runWithProgress(args, info.seconds, progress, signal, binary, (stderr) =>
    /matches no streams|does not contain any stream|Output file does not contain/i.test(stderr) ? 'This video has no sound track to extract.' : `Audio extraction failed: ${lastLines(stderr)}`,
  )
  return { format: settings.format, seconds: info.seconds ?? undefined, inputBytes, outputBytes: (await stat(outPath)).size }
}
