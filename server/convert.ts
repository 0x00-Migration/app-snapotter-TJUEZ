// The three converters. Each reads input files from disk and writes one output file.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import {
  type ImageFormat, type VideoFormat, type VideoQuality,
  parseDuration, parseProgressLine, parseVideoSize, videoArgs,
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

const LOSSY = new Set(['jpeg', 'webp', 'avif'])

/** Compress an image and, when `format` is not "same", convert it. Animated GIF and WebP stay animated. */
export async function compressImage(inPath: string, outPath: string, settings: ImageSettings): Promise<ImageResult> {
  const inputBytes = (await stat(inPath)).size
  let meta: sharp.Metadata
  try {
    meta = await sharp(inPath, { animated: true, limitInputPixels: 400_000_000 }).metadata()
  } catch (error) {
    throw new JobError(`This file is not an image this app can read (${(error as Error).message}).`, 'bad_input')
  }
  const sourceFormat = meta.format === 'jpg' ? 'jpeg' : (meta.format ?? 'jpeg')
  let format: string = settings.format === 'same' ? sourceFormat : settings.format
  if (format === 'heif') format = 'avif'
  const animated = (meta.pages ?? 1) > 1 && (format === 'gif' || format === 'webp')
  const open = () => {
    let image = sharp(inPath, { animated, limitInputPixels: 400_000_000 }).rotate()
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
