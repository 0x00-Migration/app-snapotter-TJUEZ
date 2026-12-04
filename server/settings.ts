// Checks the settings a client sends for each tool and fills in the defaults.
import { JobError, type ImageSettings, type VideoSettings } from './convert'
import { IMAGE_FORMATS, VIDEO_FORMATS, VIDEO_QUALITIES, type ImageFormat, type VideoFormat, type VideoQuality } from './formats'
import type { Tool } from './queue'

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

export function settingsFor(tool: Tool, raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (tool === 'compress-image') return { ...imageSettings(raw) }
  if (tool === 'convert-video') return { ...videoSettings(raw) }
  return {}
}
