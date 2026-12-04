import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { createApp } from '../server/app'
import { FFMPEG } from '../server/convert'
import { Store } from '../server/queue'

export function makeApp(options: { concurrency?: number } = {}) {
  const store = new Store(mkdtempSync(join(tmpdir(), 'snapotter-test-')), options)
  const handle = createApp(store)
  const call = async (method: string, path: string, body?: unknown, raw?: Uint8Array) => {
    const init: RequestInit = { method }
    if (raw) init.body = raw
    else if (body !== undefined) init.body = JSON.stringify(body)
    return handle(new Request(`http://acde.local${path}`, init))
  }
  return { store, call, handle }
}

/** Upload bytes the way the page does: announce, then 1 MiB pieces. */
export async function upload(call: ReturnType<typeof makeApp>['call'], name: string, bytes: Uint8Array, piece = 1024 * 1024) {
  const info = (await (await call('POST', '/api/uploads', { name, size: bytes.length })).json()) as { id: string }
  for (let offset = 0; offset < bytes.length; offset += piece) {
    await call('PUT', `/api/uploads/${info.id}?offset=${offset}`, undefined, bytes.subarray(offset, offset + piece))
  }
  return info.id
}

/** A noisy picture, so compression has something to do. */
export async function photo(width = 640, height = 480, format: 'png' | 'jpeg' | 'webp' = 'png') {
  const noise = Buffer.alloc(width * height * 3)
  let seed = 7
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    noise[i] = (i % 3 === 0 ? (i / 3 / width) % 256 : seed >> 16) & 0xff
  }
  return new Uint8Array(await sharp(noise, { raw: { width, height, channels: 3 } })[format]().toBuffer())
}

export async function pdf(pages: number) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([300, 300]).drawText(`page ${i + 1}`)
  return new Uint8Array(await doc.save())
}

/** Does the bundled ffmpeg run here? (The package carries a Linux x86_64 binary; a Mac cannot run it.) */
export const ffmpegRuns = (() => {
  try {
    return spawnSync(FFMPEG, ['-version'], { timeout: 5000 }).status === 0
  } catch {
    return false
  }
})()

export function sampleVideo(path: string, seconds = 2, size = '320x240') {
  const run = spawnSync(FFMPEG, [
    '-y', '-f', 'lavfi', '-i', `testsrc2=duration=${seconds}:size=${size}:rate=25`, '-f', 'lavfi', '-i', `sine=duration=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path,
  ])
  if (run.status !== 0) throw new Error(String(run.stderr))
}
