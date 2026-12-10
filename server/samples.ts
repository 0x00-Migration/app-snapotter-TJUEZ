// Sample files for trying the tools on a machine that has no pictures, PDFs or videos of its own (a fresh system, or
// the acceptance run). They are small, made on first request inside the data folder, and served read-only.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { FFMPEG, ffmpegAvailable } from './convert'
import { kindOf } from './formats'

export type Sample = { name: string; size: number; kind: string }

const NAMES = ['sample-photo-1.png', 'sample-photo-2.jpg', 'sample-photo-3.png', 'sample-a.pdf', 'sample-b.pdf', 'sample-clip.mp4'] as const
const safe = (name: string) => (NAMES as readonly string[]).includes(name)

async function picture(width: number, height: number, format: 'png' | 'jpeg', seed: number) {
  // a gradient with some texture: compresses like a photo, not like a flat colour
  const raw = Buffer.alloc(width * height * 3)
  let noise = seed
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      noise = (noise * 1103515245 + 12345) & 0x7fffffff
      const i = (y * width + x) * 3
      raw[i] = ((x * 255) / width) & 0xff
      raw[i + 1] = ((y * 255) / height) & 0xff
      raw[i + 2] = (128 + ((noise >> 16) & 0x3f)) & 0xff
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })[format]({ quality: 92 }).toBuffer()
}

async function pdf(label: string, pages: number) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([400, 300]).drawText(`${label}, page ${i + 1} of ${pages}`, { x: 40, y: 150, size: 20 })
  return doc.save()
}

function clip(path: string) {
  const run = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=duration=3:size=320x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=duration=3', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path])
  return run.status === 0
}

/** Makes the samples that are missing and lists them. The video is left out where the bundled ffmpeg cannot run. */
export async function ensureSamples(dir: string): Promise<Sample[]> {
  const folder = join(dir, 'samples')
  mkdirSync(folder, { recursive: true })
  const make: Record<string, () => Promise<Uint8Array | Buffer | null>> = {
    'sample-photo-1.png': () => picture(640, 480, 'png', 11),
    'sample-photo-2.jpg': () => picture(800, 600, 'jpeg', 23),
    'sample-photo-3.png': () => picture(480, 640, 'png', 37),
    'sample-a.pdf': () => pdf('Sample A', 2),
    'sample-b.pdf': () => pdf('Sample B', 3),
    'sample-clip.mp4': async () => null,
  }
  const list: Sample[] = []
  for (const name of NAMES) {
    const path = join(folder, name)
    if (!existsSync(path)) {
      if (name === 'sample-clip.mp4') {
        if (!ffmpegAvailable() || !clip(path)) continue
      } else {
        const bytes = await make[name]()
        if (!bytes) continue
        writeFileSync(path, bytes)
      }
    }
    list.push({ name, size: statSync(path).size, kind: kindOf(name) })
  }
  return list
}

/** The bytes of one sample, or null for a name that is not a sample. */
export function readSample(dir: string, name: string): Buffer | null {
  if (!safe(name)) return null
  const path = join(dir, 'samples', name)
  return existsSync(path) ? readFileSync(path) : null
}
