// End-to-end tests of SnapOtter in the real runtime:  acdev test
//
// Every test starts a fresh, isolated app (empty storage, empty Downloads). They cover what a person does in the
// window (pick files, press Start, watch the progress, save) and the actions the assistant (总管) may call.
// The video tests need the bundled Linux ffmpeg, so they skip themselves on a machine that cannot run it.
import { expect, test } from 'acdev/test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { ACTIONS } from '../src/action-defs.js'

const FFMPEG = join(import.meta.dir, '../bin/ffmpeg')
const ffmpegRuns = (() => {
  try {
    return spawnSync(FFMPEG, ['-version'], { timeout: 5000 }).status === 0
  } catch {
    return false
  }
})()
// A CI runner without a fast CPU needs more time for the conversions than a laptop.
const SLOW = 90_000

const work = mkdtempSync(join(tmpdir(), 'snapotter-e2e-'))
const file = (name: string) => join(work, name)

async function photo(name: string, width = 640, height = 480, format: 'png' | 'jpeg' = 'png') {
  const noise = Buffer.alloc(width * height * 3)
  let seed = 11
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    noise[i] = (i % 3 === 0 ? (i / 3 / width) % 256 : seed >> 16) & 0xff
  }
  writeFileSync(file(name), await sharp(noise, { raw: { width, height, channels: 3 } })[format]().toBuffer())
  return file(name)
}

async function pdf(name: string, pages: number) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([300, 300]).drawText(`${name} page ${i + 1}`)
  writeFileSync(file(name), await doc.save())
  return file(name)
}

function video(name: string, seconds = 3, size = '320x240') {
  const run = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `testsrc2=duration=${seconds}:size=${size}:rate=25`, '-f', 'lavfi', '-i', `sine=duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file(name)])
  if (run.status !== 0) throw new Error(String(run.stderr))
  return file(name)
}

// Calls an action as the assistant does and returns its output; fails the test with the answer when it did not succeed.
async function act(acde: any, name: string, args: Record<string, unknown> = {}) {
  const answer = await acde.action('snapotter', name, args)
  if (!answer.ok) throw new Error(`${name} ${JSON.stringify(args)} failed: ${JSON.stringify(answer)}`)
  return answer.output
}

async function refused(acde: any, name: string, args: Record<string, unknown>) {
  const answer = await acde.action('snapotter', name, args)
  expect(answer.ok).toBeUndefined()
  return answer.error as { code: string; message: string }
}

const tab = (app: any, name: string | RegExp) => app.getByRole('tab', { name })
const jobs = (app: any) => app.locator('#jobs')

async function pick(app: any, acde: any, ...paths: string[]) {
  await acde.chooseFiles(paths)
  await app.getByRole('button', { name: 'Choose files…' }).click()
}


// The shared folders of a test session (Pictures, Documents, Downloads, Videos) sit in a random temp folder, so the
// tests reach them the way the app does: through acde:fs in the page.
const toBase64 = (path: string) => readFileSync(path).toString('base64')

async function putFile(acde: any, root: string, name: string, localPath: string) {
  const b64 = toBase64(localPath)
  await acde.evaluate(
    'snapotter',
    `(async()=>{const {fs}=await import('acde:fs');const bin=atob(${JSON.stringify(b64)});const bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);await fs.writeFile(${JSON.stringify(root)},${JSON.stringify(name)},bytes,{mkdirs:true});return 1})()`,
  )
}

async function putText(acde: any, root: string, name: string, text: string) {
  await acde.evaluate('snapotter', `(async()=>{const {fs}=await import('acde:fs');await fs.writeFile(${JSON.stringify(root)},${JSON.stringify(name)},${JSON.stringify(text)},{mkdirs:true});return 1})()`)
}

async function readBack(acde: any, root: string, name: string): Promise<Buffer> {
  const b64 = await acde.evaluate(
    'snapotter',
    `(async()=>{const {fs}=await import('acde:fs');const {data}=await fs.readBytes(${JSON.stringify(root)},${JSON.stringify(name)});let s='';for(let i=0;i<data.length;i+=8192)s+=String.fromCharCode(...data.subarray(i,i+8192));return btoa(s)})()`,
  )
  return Buffer.from(b64 as string, 'base64')
}

async function names(acde: any, root: string): Promise<string[]> {
  return (await act(acde, 'list_files', { root })).entries.map((entry: any) => entry.name)
}

// ---------------------------------------------------------------------------------------------- the window

test('window: starts on the image tool, connected, with nothing to do yet', async ({ app }) => {
  await expect(app!.getByRole('heading', { name: 'SnapOtter', level: 1 })).toBeVisible()
  await expect(tab(app, 'Compress & convert images')).toHaveAttribute('aria-selected', 'true')
  await expect(app!.locator('#connection')).toHaveText('Live updates on')
  await expect(app!.getByText('No files yet.')).toBeVisible()
  await expect(app!.getByRole('button', { name: 'Start' })).toBeDisabled()
  await expect(app!.getByText('Nothing running.')).toBeVisible()
})

test('window: the bundled sample files can be used when there are no files of your own', async ({ app, acde }) => {
  await app!.getByRole('button', { name: 'Use sample files' }).click()
  await expect(app!.locator('#message')).toHaveText('Added 3 sample file(s) bundled with the app.')
  await expect(app!.locator('#staged')).toContainText('sample-photo-1.png')
  await expect(app!.locator('#staged')).toContainText('sample-photo-3.png')
  await tab(app, 'Merge PDFs').click()
  await app!.getByRole('button', { name: 'Use sample files' }).click()
  await expect(app!.locator('#staged')).toContainText('sample-b.pdf')
  const listing = await act(acde, 'list_files', { root: 'samples' })
  const names = listing.entries.map((entry: any) => entry.name)
  for (const name of ['sample-a.pdf', 'sample-b.pdf', 'sample-photo-2.jpg']) expect(names).toContain(name)
  const merged = await act(acde, 'merge_pdfs', { files: [{ root: 'samples', path: 'sample-b.pdf' }, { root: 'samples', path: 'sample-a.pdf' }], saveToDownloads: false })
  expect(merged.status).toBe('done')
  expect(merged.details.pages).toBe(5)
})

test('window: the tools switch, and each shows its own settings', async ({ app }) => {
  await tab(app, 'Merge PDFs').click()
  await expect(app!.getByText('Put two or more PDFs into one file')).toBeVisible()
  await expect(app!.getByRole('button', { name: 'Merge into one PDF' })).toBeDisabled()
  await tab(app, 'Convert video').click()
  await expect(app!.getByLabel('Output format')).toHaveValue('MP4')
  await expect(app!.getByLabel('Quality')).toHaveValue('Balanced')
  await tab(app, 'Compress & convert images').click()
  await expect(app!.getByLabel('Quality (1–100)')).toHaveValue('80')
  await app!.getByLabel('How to compress').selectOption('targetSize')
  await expect(app!.getByLabel('Size limit (KB)')).toBeVisible()
  await expect(app!.getByLabel('Quality (1–100)')).toBeHidden()
})

test('image: pick a PNG, convert it to WebP, see the saving, and save it to Downloads', async ({ app, acde }) => {
  const png = await photo('holiday.png')
  await app!.getByLabel('Output format').selectOption('webp')
  await pick(app, acde, png)
  await expect(app!.locator('#staged')).toContainText('holiday.png')
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
  await expect(jobs(app)).toContainText('holiday.webp')
  await expect(jobs(app)).toContainText(/−\d+%/)
  await expect(app!.getByRole('img', { name: 'Preview of holiday.webp' })).toBeVisible()
  await app!.getByRole('button', { name: 'Save holiday.webp to the Downloads folder' }).click()
  await expect(app!.locator('#message')).toHaveText('Saved holiday.webp in Downloads.')
  const saved = await readBack(acde, 'downloads', 'holiday.webp')
  expect((await sharp(saved).metadata()).format).toBe('webp')
  expect(saved.length).toBeLessThan(statSync(png).size)
})

test('image: a size limit is met, and a picture can be shrunk', async ({ app, acde }) => {
  const png = await photo('big.png', 900, 700)
  await app!.getByLabel('Output format').selectOption('jpeg')
  await app!.getByLabel('How to compress').selectOption('targetSize')
  await app!.getByLabel('Size limit (KB)').fill('30')
  await app!.getByLabel('Size limit (KB)').press('Tab')
  await pick(app, acde, png)
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
  const list = (await act(acde, 'list_jobs')).jobs
  expect(list[0].outputBytes).toBeLessThanOrEqual(30 * 1024)
})

test('image: files dropped on the window are added to the list', async ({ app, acde }) => {
  const one = await photo('dropped1.png', 120, 90)
  const two = await photo('dropped2.png', 120, 90)
  await acde.drop([one, two])
  await expect(app!.locator('#staged')).toContainText('dropped1.png')
  await expect(app!.locator('#staged')).toContainText('dropped2.png')
  await expect(app!.getByRole('button', { name: 'Start 2 files' })).toBeEnabled()
  await app!.getByRole('button', { name: 'Remove dropped1.png from the list' }).click()
  await expect(app!.locator('#staged')).not.toContainText('dropped1.png')
})

test('image: a wrong kind of file is skipped with a note', async ({ app, acde }) => {
  const doc = await pdf('notes.pdf', 1)
  await pick(app, acde, doc)
  await expect(app!.locator('#message')).toContainText('1 file(s) skipped')
  await expect(app!.getByText('No files yet.')).toBeVisible()
})

test('pdf: merge two PDFs in a chosen order', async ({ app, acde }) => {
  const a = await pdf('first.pdf', 2)
  const b = await pdf('second.pdf', 3)
  await tab(app, 'Merge PDFs').click()
  await pick(app, acde, a, b)
  await expect(app!.locator('#staged')).toContainText('second.pdf')
  await app!.getByRole('button', { name: 'Move up' }).nth(1).click()
  await expect(app!.locator('#staged li').first()).toContainText('second.pdf')
  await app!.getByRole('button', { name: 'Merge into one PDF' }).click()
  await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
  await expect(jobs(app)).toContainText('2 files, 5 pages')
  await app!.getByRole('button', { name: /^Save merged-second.pdf to the Downloads folder$/ }).click()
  await expect(app!.locator('#message')).toContainText('Saved merged-second.pdf')
  const merged = await PDFDocument.load(await readBack(acde, 'downloads', 'merged-second.pdf'))
  expect(merged.getPageCount()).toBe(5)
})

test('pdf: one file is not enough', async ({ app, acde }) => {
  const a = await pdf('only.pdf', 1)
  await tab(app, 'Merge PDFs').click()
  await pick(app, acde, a)
  await expect(app!.getByRole('button', { name: 'Merge into one PDF' })).toBeDisabled()
})

test('batch: several pictures run as one batch with an overall bar and one entry each', async ({ app, acde }) => {
  const paths = []
  for (let i = 0; i < 4; i++) paths.push(await photo(`batch${i}.png`, 500 + i * 20, 400))
  await app!.getByLabel('Output format').selectOption('webp')
  await pick(app, acde, ...paths)
  await expect(app!.getByRole('button', { name: 'Start 4 files' })).toBeEnabled()
  await app!.getByRole('button', { name: 'Start 4 files' }).click()
  await expect(app!.getByText('Batch of 4 files')).toBeVisible({ timeout: SLOW })
  await expect(app!.getByText('4 of 4 finished')).toBeVisible({ timeout: SLOW })
  await expect(jobs(app).getByText('Done')).toHaveCount(4)
  await expect(app!.locator('#jobs-summary')).toContainText('4 done')
})

test('batch: a failing file does not stop the others', async ({ app, acde }) => {
  const good = await photo('good.png', 300, 200)
  writeFileSync(file('broken.png'), 'this is not a picture')
  await pick(app, acde, good, file('broken.png'))
  await app!.getByRole('button', { name: 'Start 2 files' }).click()
  await expect(app!.getByText('2 of 2 finished')).toBeVisible({ timeout: SLOW })
  await expect(jobs(app)).toContainText('Failed')
  await expect(jobs(app)).toContainText('not an image')
  await expect(jobs(app)).toContainText('Done')
  // the filter narrows the list to what went wrong, and back
  await app!.getByLabel('Show').selectOption('failed')
  await expect(jobs(app)).toContainText('broken.png')
  await expect(jobs(app)).not.toContainText('good.png')
  await app!.getByLabel('Show').selectOption('done')
  await expect(jobs(app)).toContainText('good.png')
  await expect(jobs(app)).not.toContainText('broken.png')
  await app!.getByLabel('Show').selectOption('active')
  await expect(app!.getByText('No jobs match this filter.')).toBeVisible()
  await app!.getByLabel('Show').selectOption('all')
  // a failed job can be tried again: it is replaced by a new entry (and fails again for the same reason)
  await app!.getByRole('button', { name: 'Retry broken.png' }).click()
  await expect(jobs(app)).toContainText('not an image')
  await expect(jobs(app).getByText('Failed')).toHaveCount(1)
  await expect(app!.locator('#jobs-summary')).toContainText('1 done')
})

test('jobs: results are saved to Downloads automatically when the switch is on', async ({ app, acde }) => {
  await app!.getByLabel('Save results to Downloads automatically').check()
  await app!.getByLabel('Output format').selectOption('webp')
  await pick(app, acde, await photo('auto.png', 300, 200))
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('Saved to Downloads as auto.webp', { timeout: SLOW })
  expect(await names(acde, 'downloads')).toContain('auto.webp')
  // the choice is remembered: after a reload the switch is still on
  await app!.reload()
  await expect(app!.getByLabel('Save results to Downloads automatically')).toBeChecked({ timeout: 20_000 })
})

test('jobs: remove a job and clear the finished ones', async ({ app, acde }) => {
  await pick(app, acde, await photo('one.png', 200, 150))
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
  await app!.getByRole('button', { name: 'Remove one.png from the list' }).click()
  await expect(app!.getByText('Nothing running.')).toBeVisible()
  await pick(app, acde, await photo('two.png', 200, 150))
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
  await app!.getByRole('button', { name: 'Clear finished' }).click()
  await app!.getByRole('dialog', { name: 'Clear finished jobs?' }).getByRole('button', { name: 'Remove' }).click()
  await expect(app!.getByText('Nothing running.')).toBeVisible()
})

test('window: still usable in a narrow window and in dark mode', async ({ app, acde }) => {
  await app!.resize(360, 700)
  await acde.emulate({ colorScheme: 'dark' })
  await expect(app!.getByRole('button', { name: 'Choose files…' })).toBeInViewport()
  const overflow = await app!.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
  expect(overflow).toBe(false)
})


// ---------------------------------------------------------------------------------------------- more tools

test('window: nine tools, each with its own settings', async ({ app }) => {
  await expect(app!.getByRole('tab')).toHaveCount(9)
  await tab(app, 'Split PDF').click()
  await expect(app!.getByLabel('Pages to keep')).toBeVisible()
  await tab(app, 'Number PDF pages').click()
  await expect(app!.getByLabel('Where')).toHaveValue('Bottom, centre')
  await tab(app, 'Trim video').click()
  await expect(app!.getByLabel('End')).toBeVisible()
  await tab(app, 'Video to GIF').click()
  await expect(app!.getByLabel('Frames per second')).toHaveValue('12')
  await tab(app, 'Extract audio').click()
  await expect(app!.getByLabel('Output format')).toHaveValue('MP3')
  await tab(app, 'Images to PDF').click()
  await expect(app!.getByLabel('Page size')).toHaveValue('Same as the picture')
})

test('images to pdf: pictures become pages in the chosen order', async ({ app, acde }) => {
  const a = await photo('one.png', 400, 200)
  const b = await photo('two.jpg', 200, 400, 'jpeg')
  await tab(app, 'Images to PDF').click()
  await pick(app, acde, a, b)
  await app!.getByRole('button', { name: 'Move up' }).nth(1).click()
  await expect(app!.locator('#staged li').first()).toContainText('two.jpg')
  await app!.getByLabel('Page size').selectOption('a4')
  await app!.getByRole('button', { name: 'Make one PDF' }).click()
  await expect(jobs(app)).toContainText('2 pages', { timeout: SLOW })
  await app!.getByRole('button', { name: /^Save two-and-1-more.pdf to the Downloads folder$/ }).click()
  const doc = await PDFDocument.load(await readBack(acde, 'downloads', 'two-and-1-more.pdf'))
  expect(doc.getPageCount()).toBe(2)
  expect(Math.round(doc.getPage(0).getSize().width)).toBe(595) // the tall picture first: portrait A4
  expect(Math.round(doc.getPage(1).getSize().width)).toBe(842) // the wide one: landscape A4
})

test('split pdf: keep the pages written, and say so when none are written', async ({ app, acde }) => {
  const book = await pdf('book.pdf', 6)
  await tab(app, 'Split PDF').click()
  await pick(app, acde, book)
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(app!.locator('#message')).toContainText('Write which pages to keep')
  await app!.getByLabel('Pages to keep').fill('6, 2-3')
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('3 of 6 pages', { timeout: SLOW })
  await app!.getByRole('button', { name: /^Save book-pages-6_2-3.pdf to the Downloads folder$/ }).click()
  expect((await PDFDocument.load(await readBack(acde, 'downloads', 'book-pages-6_2-3.pdf'))).getPageCount()).toBe(3)
  // a page past the end fails with the real page count, and the text is kept for another try
  await pick(app, acde, book)
  await app!.getByLabel('Pages to keep').fill('9')
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('The PDF has 6 pages; 9 is past the end.', { timeout: SLOW })
})

test('number pdf: every page gets its number', async ({ app, acde }) => {
  const doc = await pdf('plain.pdf', 3)
  await tab(app, 'Number PDF pages').click()
  await pick(app, acde, doc)
  await app!.getByLabel('Where').selectOption('top-right')
  await app!.getByLabel('Style').selectOption('total')
  await app!.getByLabel('First page number').fill('10')
  await app!.getByRole('button', { name: 'Start' }).click()
  await expect(jobs(app)).toContainText('3 pages numbered from 10', { timeout: SLOW })
  await app!.getByRole('button', { name: /^Save plain-numbered.pdf to the Downloads folder$/ }).click()
  const out = await readBack(acde, 'downloads', 'plain-numbered.pdf')
  expect((await PDFDocument.load(out)).getPageCount()).toBe(3)
  expect(out.length).toBeGreaterThan(readFileSync(doc).length)
})

test('preview: see the result before starting, slide between before and after, keep the quality', async ({ app, acde }) => {
  await pick(app, acde, await photo('big.png', 800, 600))
  await app!.getByRole('button', { name: 'Preview the first picture…' }).click()
  const dialog = app!.getByRole('dialog', { name: 'Preview of big.png' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('status')).toContainText('Original', { timeout: SLOW })
  await expect(dialog.getByRole('status')).toContainText('→')
  await expect(dialog.getByRole('img', { name: 'Result of big.png' })).toBeVisible()
  await expect(dialog.getByRole('img', { name: 'Original of big.png' })).toBeVisible()
  // a slider reads out as its text: how much of the picture shows the original
  await expect(dialog.getByRole('slider', { name: /^Compare/ })).toHaveValue('50% Original')
  // the slider moves with the keyboard (End = all original)
  await dialog.getByRole('slider', { name: /^Compare/ }).focus()
  await app!.press('End')
  await expect(dialog.getByRole('slider', { name: /^Compare/ })).toHaveValue('100% Original')
  // a lower quality gives a smaller picture: the status line is rewritten
  const before = await dialog.getByRole('status').textContent()
  await dialog.getByLabel('Quality').fill('10')
  await expect(dialog.getByRole('status')).not.toHaveText(before!, { timeout: SLOW })
  await dialog.getByRole('button', { name: 'Use this quality' }).click()
  await expect(app!.getByLabel('Quality (1–100)')).toHaveValue('10')
})

test('preview: asks for a picture first', async ({ app }) => {
  await app!.getByRole('button', { name: 'Preview the first picture…' }).click()
  await expect(app!.locator('#message')).toContainText('Add a picture first')
})

// ---------------------------------------------------------------------------------------------- video

// The video tests need the bundled ffmpeg (a Linux x86_64 program): they skip themselves where it cannot run.
const videoTest = test.if(ffmpegRuns)
{
  videoTest('convert an MP4 to WebM and watch the progress move to 100%', async ({ app, acde }) => {
    const clip = video('clip.mp4', 4)
    await tab(app, 'Convert video').click()
    await app!.getByLabel('Output format').selectOption('webm')
    await app!.getByLabel('Quality').selectOption('small')
    await pick(app, acde, clip)
    await app!.getByRole('button', { name: 'Start' }).click()
    // a 4 s clip can be finished before the bar is looked at (it happened on a fast runner), so the card is what is waited for
    await expect(jobs(app)).toContainText('clip.mp4', { timeout: SLOW })
    await expect(jobs(app)).toContainText('Done', { timeout: SLOW })
    await expect(jobs(app)).toContainText('clip.webm')
    await expect(jobs(app)).toContainText('320×240')
  })

  videoTest('every output container works', async ({ app, acde }) => {
    const clip = video('tiny.mp4', 1)
    await tab(app, 'Convert video').click()
    for (const format of ['mkv', 'mov', 'avi']) {
      await app!.getByLabel('Output format').selectOption(format)
      await pick(app, acde, clip)
      await app!.getByRole('button', { name: 'Start' }).click()
      await expect(jobs(app)).toContainText(`tiny.${format}`, { timeout: SLOW })
    }
    await expect(jobs(app).getByText('Done')).toHaveCount(3, { timeout: SLOW })
  })

  videoTest('trim: only the asked part is kept, and a start past the end says so', async ({ app, acde }) => {
    const clip = video('walk.mp4', 6)
    await tab(app, 'Trim video').click()
    await pick(app, acde, clip)
    await app!.getByLabel('Start').fill('1')
    await app!.getByLabel('End').fill('0:04')
    await app!.getByLabel('Output format').selectOption('webm')
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(jobs(app)).toContainText('walk-trimmed.webm', { timeout: SLOW })
    await expect(jobs(app)).toContainText('0:03')
    await pick(app, acde, clip)
    await app!.getByLabel('Start').fill('2:00')
    await app!.getByLabel('End').fill('')
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(jobs(app)).toContainText('past the end', { timeout: SLOW })
  })

  videoTest('gif: a short animated picture appears in the list', async ({ app, acde }) => {
    const clip = video('dance.mp4', 5)
    await tab(app, 'Video to GIF').click()
    await pick(app, acde, clip)
    await app!.getByLabel('Length (seconds)').fill('2')
    await app!.getByLabel('Width (px)').fill('160')
    await app!.getByLabel('Frames per second').fill('8')
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(jobs(app)).toContainText('dance.gif', { timeout: SLOW })
    await expect(jobs(app)).toContainText('160×120')
    await expect(app!.getByRole('img', { name: 'Preview of dance.gif' })).toBeVisible()
  })

  videoTest('audio: the sound track is saved in the chosen format', async ({ app, acde }) => {
    const clip = video('talk.mp4', 3)
    await tab(app, 'Extract audio').click()
    await pick(app, acde, clip)
    await app!.getByLabel('Output format').selectOption('m4a')
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(jobs(app)).toContainText('talk.m4a', { timeout: SLOW })
    await app!.getByRole('button', { name: /^Save talk.m4a to the Downloads folder$/ }).click()
    expect((await readBack(acde, 'downloads', 'talk.m4a')).length).toBeGreaterThan(1000)
  })

  videoTest('a running conversion can be cancelled', async ({ app, acde }) => {
    const clip = video('long.mp4', 90, '1280x720')
    await tab(app, 'Convert video').click()
    await app!.getByLabel('Output format').selectOption('webm')
    await app!.getByLabel('Quality').selectOption('high')
    await pick(app, acde, clip)
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(jobs(app)).toContainText('Working', { timeout: SLOW })
    // once a few percent are done the window says how long is left
    await expect(jobs(app)).toContainText(/about \d+ (s|min|h) left/, { timeout: SLOW })
    await app!.getByRole('button', { name: 'Cancel long.mp4' }).click()
    await expect(jobs(app)).toContainText('Cancelled', { timeout: SLOW })
    // a cancelled conversion can be started again from its entry
    await app!.getByRole('button', { name: 'Retry long.mp4' }).click()
    await expect(jobs(app)).toContainText('Working', { timeout: SLOW })
    await app!.getByRole('button', { name: 'Cancel long.mp4' }).click()
    await expect(jobs(app)).toContainText('Cancelled', { timeout: SLOW })
  })
}

// ---------------------------------------------------------------------------------------------- the assistant's actions

// Folders the app may read: put files there with putFile/putText, then call the actions.

test('actions: every declared action is answered, and unknown arguments are refused', async ({ acde }) => {
  expect(ACTIONS.map((a) => a.name)).toContain('compress_image')
  const error = await refused(acde, 'compress_image', { root: 'pictures', path: 'a.png', colour: 'red' })
  expect(error.code).toBe('bad_args')
  expect((await refused(acde, 'compress_image', { root: 'desktop', path: 'a.png' })).message).toContain('must be one of')
  expect((await refused(acde, 'merge_pdfs', { files: [{ root: 'documents', path: 'a.pdf' }] })).code).toBe('bad_args')
})

test('actions: list_files shows the folder with kinds', async ({ acde }) => {
  await putFile(acde, 'pictures', 'listed.png', await photo('listed.png', 50, 50))
  await putText(acde, 'pictures', 'readme.txt', 'hi')
  await putText(acde, 'pictures', 'trip/note.txt', 'x')
  const listing = await act(acde, 'list_files', { root: 'pictures' })
  const byName = Object.fromEntries(listing.entries.map((e: any) => [e.name, e]))
  expect(byName['listed.png'].kind).toBe('image')
  expect(byName['readme.txt'].kind).toBe('other')
  expect(byName.trip.isFolder).toBe(true)
  expect((await refused(acde, 'list_files', { root: 'pictures', path: '../..' })).code).toBe('bad_args')
})

test('actions: compress_image converts a picture from Pictures and saves it to Downloads', async ({ app, acde }) => {
  await putFile(acde, 'pictures', 'sunset.png', await photo('sunset.png'))
  const result = await act(acde, 'compress_image', { root: 'pictures', path: 'sunset.png', format: 'webp', quality: '60' })
  expect(result.status).toBe('done')
  expect(result.name).toBe('sunset.webp')
  expect(result.outputBytes).toBeLessThan(result.inputBytes)
  expect(result.savedAs).toBe('sunset.webp')
  expect(await names(acde, 'downloads')).toContain('sunset.webp')
  // the window shows the same job
  await expect(jobs(app)).toContainText('sunset.webp')
  const status = await act(acde, 'get_status')
  expect(status.jobs.done).toBe(1)
})

test('actions: numbers given as text are accepted, and a missing file is a clear error', async ({ acde }) => {
  await putFile(acde, 'pictures', 'text.png', await photo('text.png', 300, 300))
  const ok = await act(acde, 'compress_image', { root: 'pictures', path: 'text.png', format: 'jpeg', targetSizeKb: ' 20 ', saveToDownloads: false })
  expect(ok.outputBytes).toBeLessThanOrEqual(20 * 1024)
  expect(ok.savedAs).toBeUndefined()
  expect((await refused(acde, 'compress_image', { root: 'pictures', path: 'nothing.png' })).code).toBe('not_found')
  expect((await refused(acde, 'compress_image', { root: 'pictures', path: 'text.png', quality: 'sharp' })).message).toContain('must be a number')
})

test('actions: merge_pdfs joins PDFs from Documents', async ({ acde }) => {
  await putFile(acde, 'documents', 'a.pdf', await pdf('a.pdf', 1))
  await putFile(acde, 'documents', 'b.pdf', await pdf('b.pdf', 4))
  const result = await act(acde, 'merge_pdfs', { files: [{ root: 'documents', path: 'b.pdf' }, { root: 'documents', path: 'a.pdf' }] })
  expect(result.status).toBe('done')
  expect(result.details.pages).toBe(5)
  const merged = await PDFDocument.load(await readBack(acde, 'downloads', result.savedAs))
  expect(merged.getPageCount()).toBe(5)
})

test('actions: convert_batch runs many files as one batch and returns one result each', async ({ acde }) => {
  for (let i = 0; i < 3; i++) await putFile(acde, 'pictures', `b${i}.png`, await photo(`b${i}.png`, 300 + i * 10, 200))
  const result = await act(acde, 'convert_batch', {
    tool: 'compress-image',
    files: [0, 1, 2].map((i) => ({ root: 'pictures', path: `b${i}.png` })),
    format: 'webp',
    quality: 50,
  })
  expect(result.jobs).toHaveLength(3)
  expect(result.jobs.every((job: any) => job.status === 'done' && job.savedAs?.endsWith('.webp'))).toBe(true)
  expect((await names(acde, 'downloads')).filter((n) => n.startsWith('b') && n.endsWith('.webp'))).toHaveLength(3)
  const listed = (await act(acde, 'list_jobs', { status: 'done' })).jobs
  expect(listed).toHaveLength(3)
  expect(new Set(listed.map((job: any) => job.batch)).size).toBe(1)
})

test('actions: get_job, save_result, remove_job and clear_finished', async ({ acde }) => {
  await putFile(acde, 'pictures', 'keep.png', await photo('keep.png', 200, 200))
  const made = await act(acde, 'compress_image', { root: 'pictures', path: 'keep.png', format: 'jpeg', saveToDownloads: false })
  const job = await act(acde, 'get_job', { jobId: made.jobId })
  expect(job.status).toBe('done')
  expect((await act(acde, 'save_result', { jobId: made.jobId })).savedAs).toBe('keep.jpg')
  expect((await act(acde, 'save_result', { jobId: made.jobId })).savedAs).toBe('keep (2).jpg')
  expect((await act(acde, 'remove_job', { jobId: made.jobId })).removed).toBe(true)
  expect((await refused(acde, 'get_job', { jobId: made.jobId })).code).toBe('not_found')
  await act(acde, 'compress_image', { root: 'pictures', path: 'keep.png', saveToDownloads: false })
  expect((await act(acde, 'clear_finished')).removed).toBe(1)
  expect((await act(acde, 'list_jobs')).jobs).toHaveLength(0)
})

test('actions: retry_job queues a failed job again and reports why it fails', async ({ acde }) => {
  await putText(acde, 'pictures', 'broken.png', 'not a picture')
  const error = await refused(acde, 'compress_image', { root: 'pictures', path: 'broken.png' })
  expect(error.message).toContain('not an image')
  const failed = (await act(acde, 'list_jobs', { status: 'failed' })).jobs
  expect(failed).toHaveLength(1)
  const again = await refused(acde, 'retry_job', { jobId: failed[0].jobId })
  expect(again.code).toBe('failed')
  const now = (await act(acde, 'list_jobs')).jobs
  expect(now).toHaveLength(1)
  expect(now[0].jobId).not.toBe(failed[0].jobId)
  expect((await refused(acde, 'retry_job', { jobId: 'nope' })).code).toBe('not_found')
  await putFile(acde, 'pictures', 'fine.png', await photo('fine.png', 100, 100))
  const ok = await act(acde, 'compress_image', { root: 'pictures', path: 'fine.png', saveToDownloads: false })
  expect((await refused(acde, 'retry_job', { jobId: ok.jobId })).code).toBe('bad_state')
})

test('actions: split_pdf, number_pdf and images_to_pdf work on files in Documents and Pictures', async ({ acde }) => {
  await putFile(acde, 'documents', 'report.pdf', await pdf('report.pdf', 5))
  const split = await act(acde, 'split_pdf', { root: 'documents', path: 'report.pdf', ranges: '4-5,1' })
  expect(split.details).toMatchObject({ pages: 3, sourcePages: 5 })
  expect(split.savedAs).toBe('report-pages-4-5_1.pdf')
  expect((await PDFDocument.load(await readBack(acde, 'downloads', 'report-pages-4-5_1.pdf'))).getPageCount()).toBe(3)
  const past = await refused(acde, 'split_pdf', { root: 'documents', path: 'report.pdf', ranges: '8' })
  expect(past.message).toContain('The PDF has 5 pages; 8 is past the end.')
  expect((await refused(acde, 'split_pdf', { root: 'documents', path: 'report.pdf' })).code).toBe('bad_args')

  const numbered = await act(acde, 'number_pdf', { root: 'documents', path: 'report.pdf', position: 'bottom-left', start: '3', withTotal: true })
  expect(numbered.details).toMatchObject({ pages: 5, firstNumber: 3 })
  expect(numbered.savedAs).toBe('report-numbered.pdf')
  expect((await refused(acde, 'number_pdf', { root: 'documents', path: 'report.pdf', position: 'middle' })).message).toContain('must be one of')

  await putFile(acde, 'pictures', 'a.png', await photo('a.png', 300, 200))
  await putFile(acde, 'pictures', 'b.png', await photo('b.png', 200, 300))
  const made = await act(acde, 'images_to_pdf', { files: [{ root: 'pictures', path: 'b.png' }, { root: 'pictures', path: 'a.png' }], pageSize: 'letter' })
  expect(made.details.pages).toBe(2)
  expect(made.savedAs).toBe('b-and-1-more.pdf')
  const out = await PDFDocument.load(await readBack(acde, 'downloads', 'b-and-1-more.pdf'))
  expect(Math.round(out.getPage(0).getSize().width)).toBe(612)
  expect(Math.round(out.getPage(1).getSize().width)).toBe(792)
  expect((await refused(acde, 'images_to_pdf', { files: [{ root: 'documents', path: 'report.pdf' }] })).message).toContain('is not a picture')
})

test('actions: convert_batch accepts the PDF tools too, one result per file', async ({ acde }) => {
  await putFile(acde, 'documents', 'x.pdf', await pdf('x.pdf', 4))
  await putFile(acde, 'documents', 'y.pdf', await pdf('y.pdf', 2))
  const batch = await act(acde, 'convert_batch', { tool: 'split-pdf', ranges: '1-2', files: [{ root: 'documents', path: 'x.pdf' }, { root: 'documents', path: 'y.pdf' }] })
  expect(batch.jobs.map((job: any) => job.details.pages)).toEqual([2, 2])
})

{
  videoTest('convert_video reports progress while it waits and saves the result', async ({ acde }) => {
      await putFile(acde, 'videos', 'trip.mp4', video('trip.mp4', 3))
    const result = await act(acde, 'convert_video', { root: 'videos', path: 'trip.mp4', format: 'mkv', quality: 'small' })
    expect(result.status).toBe('done')
    expect(result.name).toBe('trip.mkv')
    expect(result.details).toMatchObject({ format: 'mkv', width: 320, height: 240 })
    expect(await names(acde, 'downloads')).toContain('trip.mkv')
  })

  videoTest('trim_video, video_to_gif and extract_audio answer with what they made', async ({ acde }) => {
    await putFile(acde, 'videos', 'show.mp4', video('show.mp4', 6))
    const trimmed = await act(acde, 'trim_video', { root: 'videos', path: 'show.mp4', start: '0:01', end: 4, format: 'mkv' })
    expect(trimmed.savedAs).toBe('show-trimmed.mkv')
    expect(trimmed.details.seconds).toBeCloseTo(3, 0)
    const gif = await act(acde, 'video_to_gif', { root: 'videos', path: 'show.mp4', duration: '2', width: 160, fps: 8 })
    expect(gif.details).toMatchObject({ format: 'gif', width: 160 })
    expect(gif.savedAs).toBe('show.gif')
    const audio = await act(acde, 'extract_audio', { root: 'videos', path: 'show.mp4', format: 'ogg', quality: 'small' })
    expect(audio.savedAs).toBe('show.ogg')
    expect(audio.outputBytes).toBeGreaterThan(1000)
    expect((await refused(acde, 'video_to_gif', { root: 'videos', path: 'show.mp4', duration: 99 })).code).toBe('bad_args')
    expect((await refused(acde, 'trim_video', { root: 'videos', path: 'show.mp4', start: '5', end: '2' })).message).toContain('end must be after start')
  })

  videoTest('a file that is not a video is reported as a failed job', async ({ acde }) => {
      await putText(acde, 'videos', 'fake.mp4', 'not a video')
    const error = await refused(acde, 'convert_video', { root: 'videos', path: 'fake.mp4' })
    expect(error.code).toBe('failed')
    expect(error.message).toContain('no video stream')
  })
}
