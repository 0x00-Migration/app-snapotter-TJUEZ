// Formats, file kinds and the ffmpeg arguments. Pure functions, no I/O, so they are easy to test.
// The video settings follow the upstream SnapOtter `convert-video` tool: five containers, three quality
// presets mapped to a CRF (H.264: 18/23/28, VP9: 24/32/40).

export const IMAGE_FORMATS = ['same', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]
export const VIDEO_FORMATS = ['mp4', 'mov', 'webm', 'avi', 'mkv'] as const
export type VideoFormat = (typeof VIDEO_FORMATS)[number]
export const VIDEO_QUALITIES = ['high', 'balanced', 'small'] as const
export type VideoQuality = (typeof VIDEO_QUALITIES)[number]

export const AUDIO_FORMATS = ['mp3', 'm4a', 'ogg', 'wav'] as const
export type AudioFormat = (typeof AUDIO_FORMATS)[number]
export const NUMBER_POSITIONS = ['bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left'] as const
export type NumberPosition = (typeof NUMBER_POSITIONS)[number]
export const PAGE_SIZES = ['fit', 'a4', 'letter'] as const
export type PageSize = (typeof PAGE_SIZES)[number]

export type FileKind = 'image' | 'pdf' | 'video' | 'other'

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'jpe', 'png', 'webp', 'avif', 'gif', 'tif', 'tiff', 'bmp', 'heif', 'svg'])
const VIDEO_EXT = new Set(['mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', 'mpg', 'mpeg', 'wmv', 'flv', 'ogv', '3gp', 'ts', 'mts'])

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function kindOf(name: string): FileKind {
  const ext = extensionOf(name)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (VIDEO_EXT.has(ext)) return 'video'
  return 'other'
}

export const MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  tiff: 'image/tiff',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
}

/** File extension used for an output format name ("jpeg" -> "jpg"). */
export function extFor(format: string): string {
  return format === 'jpeg' ? 'jpg' : format
}

/** A file name safe to write under a folder: no path parts, no control characters, not empty. */
export function safeName(name: string, fallback = 'file'): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim()
  if (!cleaned) return fallback
  // A long name is shortened in the middle of the name, never at the end: the extension is how the kind of file is known.
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : ''
  let stem = [...(ext ? cleaned.slice(0, dot) : cleaned)].slice(0, Math.max(1, 120 - ext.length))
  // file systems count bytes (255 on Linux), and a name in Chinese or with emoji takes up to 4 per character
  while (stem.length > 1 && Buffer.byteLength(stem.join('') + ext) > 200) stem.pop()
  return stem.join('') + ext
}

/** `photo.png` + `webp` -> `photo.webp`; when `taken` already holds the name, `photo (2).webp`. */
export function outputName(inputName: string, format: string, taken: ReadonlySet<string> = new Set()): string {
  const clean = safeName(inputName)
  const dot = clean.lastIndexOf('.')
  const stem = dot > 0 ? clean.slice(0, dot) : clean
  const ext = extFor(format)
  let candidate = `${stem}.${ext}`
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem} (${n}).${ext}`
  return candidate
}

const CRF: Record<VideoQuality, { h264: number; vp9: number }> = {
  high: { h264: 18, vp9: 24 },
  balanced: { h264: 23, vp9: 32 },
  small: { h264: 28, vp9: 40 },
}

/**
 * ffmpeg arguments between `-i <in>` and the output path. The app shares a 1 GiB memory limit with the page
 * and the runtime, so the encoders are kept lean: two threads, a short look-ahead, a fast preset.
 */
export function videoArgs(format: VideoFormat, quality: VideoQuality): string[] {
  const crf = CRF[quality]
  if (format === 'webm') {
    return [
      '-c:v', 'libvpx-vp9', '-crf', String(crf.vp9), '-b:v', '0',
      '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-lag-in-frames', '10', '-threads', '2',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'libopus', '-b:a', '96k',
    ]
  }
  const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf.h264), '-threads', '2', '-pix_fmt', 'yuv420p']
  if (format === 'avi') return [...h264, '-c:a', 'libmp3lame', '-b:a', '192k']
  if (format === 'mkv') return [...h264, '-c:a', 'aac', '-b:a', '128k']
  // mp4 and mov
  return [...h264, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart']
}

/** "Duration: 00:01:02.50" in ffmpeg's banner -> seconds, or null. */
export function parseDuration(banner: string): number | null {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(banner)
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

/** One `-progress pipe:1` line (`out_time_us=1234567`) -> seconds encoded so far, or null. */
export function parseProgressLine(line: string): number | null {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim())
  if (!match) return null
  // both out_time_us and out_time_ms carry microseconds in ffmpeg
  return Number(match[1]) / 1_000_000
}

/** Video size from ffmpeg's banner, `1280x720`, or null. */
export function parseVideoSize(banner: string): { width: number; height: number } | null {
  const match = /Stream #\d+:\d+.*Video:.*?[ ,](\d{2,5})x(\d{2,5})[ ,\[]/.exec(banner)
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

// ---------- trimming, GIFs, audio ----------

/**
 * A time as people write it: seconds ("90", "12.5") or clock style ("1:30", "01:02:03.5") -> seconds, or null when it
 * is not a time. A bare number may use a comma as the decimal mark.
 */
export function parseTime(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim().replace(',', '.')
  if (!text) return null
  const parts = text.split(':')
  if (parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return null
  return parts.reduce((total, part) => total * 60 + Number(part), 0)
}

/** Seconds -> "1:02" / "1:02:03" for messages. */
export function formatClock(seconds: number): string {
  const whole = Math.floor(seconds)
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const sec = String(whole % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** ffmpeg arguments that turn the first seconds of a video into a GIF (one pass: palette and dither in one graph). */
export function gifFilter(width: number, fps: number): string {
  return `fps=${fps},scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`
}

const AUDIO_KBPS = { high: 256, balanced: 160, small: 96 } as const

/** ffmpeg audio arguments for a target format; WAV ignores the quality. */
export function audioArgs(format: AudioFormat, quality: VideoQuality): string[] {
  const rate = `${AUDIO_KBPS[quality]}k`
  if (format === 'mp3') return ['-c:a', 'libmp3lame', '-b:a', rate]
  if (format === 'm4a') return ['-c:a', 'aac', '-b:a', rate, '-movflags', '+faststart']
  if (format === 'ogg') return ['-c:a', 'libopus', '-b:a', `${Math.min(AUDIO_KBPS[quality], 192)}k`]
  return ['-c:a', 'pcm_s16le']
}

// ---------- PDF pages ----------

/**
 * "1-3, 5, 8-" -> zero-based page indices in the order written (duplicates kept: "1,1" copies page 1 twice).
 * An open end ("8-") runs to the last page. Throws an Error with a sentence a person can act on.
 */
export const MAX_SELECTED_PAGES = 5000

export function parsePageRanges(text: string, pageCount: number): number[] {
  const result: number[] = []
  const pieces = text.split(/[,;\s]+/).filter(Boolean)
  if (pieces.length === 0) throw new Error('Say which pages to keep, for example 1-3,5.')
  for (const piece of pieces) {
    const match = /^(\d+)?(?:(-)(\d+)?)?$/.exec(piece)
    if (!match || (!match[1] && !match[3])) throw new Error(`"${piece}" is not a page or a range of pages (use 1-3,5).`)
    const from = match[1] ? Number(match[1]) : 1
    const to = match[2] ? (match[3] ? Number(match[3]) : pageCount) : from
    if (from < 1 || to < 1) throw new Error('Pages are counted from 1.')
    if (from > pageCount || to > pageCount) throw new Error(`The PDF has ${pageCount} page${pageCount === 1 ? '' : 's'}; ${Math.max(from, to)} is past the end.`)
    if (to < from) throw new Error(`"${piece}" runs backwards; write it as ${to}-${from}.`)
    if (result.length + (to - from + 1) > MAX_SELECTED_PAGES) throw new Error(`That would write more than ${MAX_SELECTED_PAGES} pages; shorten the list.`)
    for (let page = from; page <= to; page++) result.push(page - 1)
  }
  return result
}

/** Page labels: "3" or "3 of 12". */
export function pageLabel(number: number, total: number, withTotal: boolean): string {
  return withTotal ? `${number} of ${total}` : String(number)
}
