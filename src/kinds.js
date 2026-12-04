// What kind of file a name is, by extension (the same lists as server/formats.ts).
const IMAGE = new Set(['jpg', 'jpeg', 'jpe', 'png', 'webp', 'avif', 'gif', 'tif', 'tiff', 'bmp', 'heif', 'svg'])
const VIDEO = new Set(['mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', 'mpg', 'mpeg', 'wmv', 'flv', 'ogv', '3gp', 'ts', 'mts'])

export function kindOf(name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  if (IMAGE.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (VIDEO.has(ext)) return 'video'
  return 'other'
}

// In the order of the tabs. MULTI tools turn all their files into one result, in the order listed.
export const TOOL_KIND = {
  'compress-image': 'image',
  'images-to-pdf': 'image',
  'merge-pdf': 'pdf',
  'split-pdf': 'pdf',
  'number-pdf': 'pdf',
  'convert-video': 'video',
  'trim-video': 'video',
  'video-to-gif': 'video',
  'extract-audio': 'video',
}
export const TOOLS = Object.keys(TOOL_KIND)
export const MULTI = new Set(['merge-pdf', 'images-to-pdf'])

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export function pickerTypes(tool) {
  const kind = TOOL_KIND[tool]
  if (kind === 'image') return [{ description: 'Images', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif', '.tif', '.tiff', '.bmp', '.heif', '.svg'] } }]
  if (kind === 'pdf') return [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }]
  return [{ description: 'Video', accept: { 'video/*': ['.mp4', '.m4v', '.mov', '.webm', '.avi', '.mkv', '.mpg', '.mpeg', '.wmv', '.flv', '.ogv', '.3gp', '.ts', '.mts'] } }]
}
