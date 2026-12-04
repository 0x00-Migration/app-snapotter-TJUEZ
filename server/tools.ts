// The tools the app offers: what kind of file each takes, whether one job takes several files, and which ones run ffmpeg.
import type { FileKind } from './formats'

export const TOOL_TABLE = {
  'compress-image': { kind: 'image', multi: false, ffmpeg: false },
  'images-to-pdf': { kind: 'image', multi: true, ffmpeg: false },
  'merge-pdf': { kind: 'pdf', multi: true, ffmpeg: false },
  'split-pdf': { kind: 'pdf', multi: false, ffmpeg: false },
  'number-pdf': { kind: 'pdf', multi: false, ffmpeg: false },
  'convert-video': { kind: 'video', multi: false, ffmpeg: true },
  'trim-video': { kind: 'video', multi: false, ffmpeg: true },
  'video-to-gif': { kind: 'video', multi: false, ffmpeg: true },
  'extract-audio': { kind: 'video', multi: false, ffmpeg: true },
} as const satisfies Record<string, { kind: FileKind; multi: boolean; ffmpeg: boolean }>

export type Tool = keyof typeof TOOL_TABLE
export const TOOLS = Object.keys(TOOL_TABLE) as Tool[]
