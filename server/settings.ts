// Checks the settings a client sends for each tool and fills in the defaults.
import { JobError, type AudioSettings, type GifSettings, type ImagesToPdfSettings, type ImageSettings, type NumberSettings, type SplitSettings, type TrimSettings, type VideoSettings } from './convert'
import {
  AUDIO_FORMATS, IMAGE_FORMATS, NUMBER_POSITIONS, PAGE_SIZES, VIDEO_FORMATS, VIDEO_QUALITIES, parseTime,
  type AudioFormat, type ImageFormat, type NumberPosition, type PageSize, type VideoFormat, type VideoQuality,
} from './formats'
import type { Tool } from './tools'

/** Numbers may arrive as text ("80"): weaker assistants and form fields both do that. */
function toNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const n = typeof value === 'string' ? Number(value.trim()) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new JobError(`${name} must be a number`, 'bad_settings')
  return n
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T, name: string): T {
  if (value === undefined || value === null || value === '') return fallback
  const text = String(value).toLowerCase().replace(/^jpg$/, 'jpeg')
  if (!(allowed as readonly string[]).includes(text)) throw new JobError(`${name} must be one of: ${allowed.join(', ')}`, 'bad_settings')
  return text as T
}

export function imageSettings(raw: Record<string, unknown> = {}): ImageSettings {
  const format = oneOf<ImageFormat>(raw.format, IMAGE_FORMATS, 'same', 'format')
  const quality = toNumber(raw.quality, 'quality') ?? 80
  if (quality < 1 || quality > 100) throw new JobError('quality must be between 1 and 100', 'bad_settings')
  const targetSizeKb = toNumber(raw.targetSizeKb, 'targetSizeKb')
  if (targetSizeKb !== undefined && targetSizeKb <= 0) throw new JobError('targetSizeKb must be above 0', 'bad_settings')
  const maxWidth = toNumber(raw.maxWidth, 'maxWidth')
  if (maxWidth !== undefined && (maxWidth < 0 || maxWidth > 20000)) throw new JobError('maxWidth must be between 0 and 20000', 'bad_settings')
  const mode = raw.mode === 'targetSize' || (raw.mode === undefined && targetSizeKb !== undefined) ? 'targetSize' : 'quality'
  if (mode === 'targetSize' && targetSizeKb === undefined) throw new JobError('targetSizeKb is required for the target-size mode', 'bad_settings')
  return { format, mode, quality: Math.round(quality), targetSizeKb, maxWidth: maxWidth ? Math.round(maxWidth) : undefined }
}

export function videoSettings(raw: Record<string, unknown> = {}): VideoSettings {
  return {
    format: oneOf<VideoFormat>(raw.format, VIDEO_FORMATS, 'mp4', 'format'),
    quality: oneOf<VideoQuality>(raw.quality, VIDEO_QUALITIES, 'balanced', 'quality'),
  }
}

/** A time field: seconds or clock style ("1:30"); undefined when left empty. */
function timeField(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const seconds = parseTime(value)
  if (seconds === null) throw new JobError(`${name} must be a time such as 90 or 1:30`, 'bad_settings')
  return seconds
}

function intField(raw: unknown, name: string, fallback: number, min: number, max: number): number {
  const n = toNumber(raw, name) ?? fallback
  if (n < min || n > max) throw new JobError(`${name} must be between ${min} and ${max}`, 'bad_settings')
  return Math.round(n)
}

export function trimSettings(raw: Record<string, unknown> = {}): TrimSettings {
  const start = timeField(raw.start, 'start') ?? 0
  const end = timeField(raw.end, 'end')
  if (end !== undefined && end <= start) throw new JobError('end must be after start', 'bad_settings')
  return { start, ...(end !== undefined ? { end } : {}), ...videoSettings(raw) }
}

export function gifSettings(raw: Record<string, unknown> = {}): GifSettings {
  const duration = toNumber(raw.duration, 'duration') ?? 5
  if (duration <= 0 || duration > 30) throw new JobError('duration must be above 0 and at most 30 seconds', 'bad_settings')
  return { start: timeField(raw.start, 'start') ?? 0, duration, width: intField(raw.width, 'width', 480, 64, 1280), fps: intField(raw.fps, 'fps', 12, 1, 30) }
}

export function audioSettings(raw: Record<string, unknown> = {}): AudioSettings {
  return {
    format: oneOf<AudioFormat>(raw.format, AUDIO_FORMATS, 'mp3', 'format'),
    quality: oneOf<VideoQuality>(raw.quality, VIDEO_QUALITIES, 'balanced', 'quality'),
  }
}

export function splitSettings(raw: Record<string, unknown> = {}): SplitSettings {
  const ranges = typeof raw.ranges === 'string' ? raw.ranges.trim() : ''
  if (!ranges) throw new JobError('ranges is required, for example 1-3,5', 'bad_settings')
  if (ranges.length > 200) throw new JobError('ranges is too long', 'bad_settings')
  return { ranges }
}

export function numberSettings(raw: Record<string, unknown> = {}): NumberSettings {
  const withTotal = raw.withTotal === true || raw.withTotal === 'true' || raw.format === 'n of total'
  return {
    position: oneOf<NumberPosition>(raw.position, NUMBER_POSITIONS, 'bottom-center', 'position'),
    start: intField(raw.start, 'start', 1, 0, 100000),
    withTotal,
  }
}

export function imagesToPdfSettings(raw: Record<string, unknown> = {}): ImagesToPdfSettings {
  return { pageSize: oneOf<PageSize>(raw.pageSize, PAGE_SIZES, 'fit', 'pageSize') }
}

export function settingsFor(tool: Tool, raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (tool === 'compress-image') return { ...imageSettings(raw) }
  if (tool === 'convert-video') return { ...videoSettings(raw) }
  if (tool === 'trim-video') return { ...trimSettings(raw) }
  if (tool === 'video-to-gif') return { ...gifSettings(raw) }
  if (tool === 'extract-audio') return { ...audioSettings(raw) }
  if (tool === 'split-pdf') return { ...splitSettings(raw) }
  if (tool === 'number-pdf') return { ...numberSettings(raw) }
  if (tool === 'images-to-pdf') return { ...imagesToPdfSettings(raw) }
  return {}
}
