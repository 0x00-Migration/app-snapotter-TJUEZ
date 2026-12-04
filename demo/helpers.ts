// Shared pieces of the demo recordings (not part of the test suite): run them with
//   acdev test demo/ui.demo.ts --video=on --timeout 300000
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import sharp from 'sharp'

export const FFMPEG = join(import.meta.dir, '../bin/ffmpeg')
export const work = mkdtempSync(join(tmpdir(), 'snapotter-demo-'))
export const file = (name: string) => join(work, name)
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// A picture with a gradient, a sun and grain, so sizes before and after look like those of real photos.
export async function picture(name: string, hue: number, width = 1600, height = 1000) {
  const raw = Buffer.alloc(width * height * 3)
  let seed = hue + 7
  const hsl = (h: number, s: number, l: number) => {
    const a = s * Math.min(l, 1 - l)
    const f = (n: number) => l - a * Math.max(-1, Math.min((n + h / 30) % 12 - 3, 9 - ((n + h / 30) % 12), 1))
    return [f(0) * 255, f(8) * 255, f(4) * 255]
  }
  const cx = width * 0.7
  const cy = height * 0.35
  const r = height * 0.2
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = (x / width + y / height) / 2
      let [red, green, blue] = hsl((hue + 80 * t) % 360, 0.7, 0.55 - 0.2 * t)
      if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) [red, green, blue] = hsl((hue + 160) % 360, 0.8, 0.7)
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const grain = ((seed >> 16) & 63) - 32
      const i = (y * width + x) * 3
      raw[i] = Math.max(0, Math.min(255, red + grain))
      raw[i + 1] = Math.max(0, Math.min(255, green + grain))
      raw[i + 2] = Math.max(0, Math.min(255, blue + grain))
    }
  }
  writeFileSync(file(name), await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer())
  return file(name)
}

export async function pdf(name: string, pages: number, color: [number, number, number]) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([420, 594])
    page.drawRectangle({ x: 0, y: 0, width: 420, height: 594, color: rgb(...color) })
    page.drawText(`${name}`, { x: 40, y: 330, size: 28, font, color: rgb(1, 1, 1) })
    page.drawText(`page ${i + 1} of ${pages}`, { x: 40, y: 290, size: 18, font, color: rgb(1, 1, 1) })
  }
  writeFileSync(file(name), await doc.save())
  return file(name)
}

export function video(name: string, seconds: number, size = '1280x720') {
  const run = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `testsrc2=duration=${seconds}:size=${size}:rate=30`, '-f', 'lavfi', '-i', `sine=frequency=330:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file(name)])
  if (run.status !== 0) throw new Error(String(run.stderr))
  return file(name)
}

// Puts a note over the window (demo only, nothing of the app changes) so a recording says what is happening.
export async function note(acde: any, html: string) {
  const source = `(()=>{let n=document.getElementById('demo-note');if(!n){n=document.createElement('div');n.id='demo-note';n.style.cssText='position:fixed;left:50%;bottom:14px;transform:translateX(-50%);max-width:92%;z-index:99999;background:#111c;color:#fff;font:600 15px/1.35 system-ui,sans-serif;padding:9px 16px;border-radius:10px;box-shadow:0 4px 18px #0008;pointer-events:none;white-space:pre-wrap;text-align:center';document.body.append(n)}n.innerHTML=${JSON.stringify(html)};return 1})()`
  await acde.evaluate('snapotter', source)
}

export async function putFile(acde: any, root: string, name: string, localPath: string) {
  const b64 = (await Bun.file(localPath).bytes()).toBase64()
  await acde.evaluate(
    'snapotter',
    `(async()=>{const {fs}=await import('acde:fs');const bin=atob(${JSON.stringify(b64)});const bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);await fs.writeFile(${JSON.stringify(root)},${JSON.stringify(name)},bytes,{mkdirs:true});return 1})()`,
  )
}

// Records the window while `body` runs: PNG frames in $DEMO_OUT/<name>/ and a frames.txt for ffmpeg's concat demuxer
// with the real time each frame was shown (screenshots take about 35 ms, so this is roughly 12 frames a second).
export async function recorded(acde: any, name: string, body: () => Promise<void>) {
  const dir = join(process.env.DEMO_OUT ?? work, name)
  mkdirSync(dir, { recursive: true })
  const frames: { file: string; at: number }[] = []
  let running = true
  const started = performance.now()
  let last = ''
  const loop = (async () => {
    while (running) {
      try {
        const shot = await acde.screenshot('snapotter')
        const hash = String(shot.png.length) + String(shot.png[Math.floor(shot.png.length / 2)])
        const file = `f${String(frames.length).padStart(5, '0')}.png`
        writeFileSync(join(dir, file), shot.png)
        frames.push({ file, at: performance.now() - started })
        last = hash
      } catch {
        // a screenshot that fails (the window reloads) is skipped
      }
      await pause(10)
    }
  })()
  try {
    await body()
  } finally {
    running = false
    await loop
    const lines: string[] = []
    frames.forEach((frame, i) => {
      const next = frames[i + 1]?.at ?? frame.at + 1000
      lines.push(`file '${frame.file}'`, `duration ${((next - frame.at) / 1000).toFixed(3)}`)
    })
    if (frames.length) lines.push(`file '${frames[frames.length - 1].file}'`)
    writeFileSync(join(dir, 'frames.txt'), `${lines.join('\n')}\n`)
    console.log(`demo: ${name}: ${frames.length} frames in ${((performance.now() - started) / 1000).toFixed(1)} s -> ${dir}`)
  }
}
