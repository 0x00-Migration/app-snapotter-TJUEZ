// Formats, file kinds and the ffmpeg arguments. Pure functions, no I/O, so they are easy to test.
// The video settings follow the upstream SnapOtter `convert-video` tool: five containers, three quality
// presets mapped to a CRF (H.264: 18/23/28, VP9: 24/32/40).

export const IMAGE_FORMATS = ['same', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]
export const VIDEO_FORMATS = ['mp4', 'mov', 'webm', 'avi', 'mkv'] as const
export type VideoFormat = (typeof VIDEO_FORMATS)[number]
export const VIDEO_QUALITIES = ['high', 'balanced', 'small'] as const
export type VideoQuality = (typeof VIDEO_QUALITIES)[number]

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
}

/** File extension used for an output format name ("jpeg" -> "jpg"). */
export function extFor(format: string): string {
  return format === 'jpeg' ? 'jpg' : format
}

/** A file name safe to write under a folder: no path parts, no control characters, not empty. */
export function safeName(name: string, fallback = 'file'): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim()
  return cleaned.slice(0, 120) || fallback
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
