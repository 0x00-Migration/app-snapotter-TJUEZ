// Recording 1: what a person does. Batch of pictures, merging PDFs, a video conversion.
import { expect, test } from 'acdev/test'
import { note, pause, picture, pdf, recorded, video } from './helpers.ts'

const tab = (app: any, name: string) => app.getByRole('tab', { name })
async function pick(app: any, acde: any, ...paths: string[]) {
  await acde.chooseFiles(paths)
  await app.getByRole('button', { name: 'Choose files…' }).click()
}

test('demo: batch of pictures', async ({ app, acde }) => {
  const files = [await picture('hero.png', 0), await picture('hero-green.png', 100), await picture('hero-blue.png', 200), await picture('hero-violet.png', 270)]
  await recorded(acde, 'ui-images', async () => {
    await pause(1200)
    await note(acde, 'Compress and convert pictures: choose four files')
    await app!.getByLabel('Output format').selectOption('webp')
    await pick(app, acde, ...files)
    await pause(1500)
    await note(acde, 'WebP, one batch with an overall bar')
    await app!.getByRole('button', { name: 'Start 4 files' }).click()
    await expect(app!.locator('#jobs')).toContainText('Done', { timeout: 60000 })
    await expect(app!.locator('#jobs').getByText('Done')).toHaveCount(4, { timeout: 60000 })
    await note(acde, 'Every file shows its size before and after')
    await pause(3000)
  })
})

test('demo: merge PDFs', async ({ app, acde }) => {
  const a = await pdf('contract-a.pdf', 3, [0.8, 0.2, 0.2])
  const b = await pdf('contract-b.pdf', 2, [0.2, 0.4, 0.8])
  await recorded(acde, 'ui-pdf', async () => {
    await tab(app, 'Merge PDFs').click()
    await pause(1000)
    await note(acde, 'Merge PDFs: add two files')
    await pick(app, acde, a, b)
    await pause(1500)
    await note(acde, 'Put contract-b first')
    await app!.getByRole('button', { name: 'Move up' }).last().click()
    await pause(1800)
    await app!.getByRole('button', { name: 'Merge into one PDF' }).click()
    await expect(app!.locator('#jobs')).toContainText('Done', { timeout: 30000 })
    await note(acde, 'Merged: 5 pages, in the chosen order')
    await pause(3000)
  })
})

test('demo: video conversion with live progress', async ({ app, acde }) => {
  const clip = video('holiday.mp4', 12)
  await recorded(acde, 'ui-video', async () => {
    await tab(app, 'Convert video').click()
    await pause(1000)
    await note(acde, 'Convert video: MP4 to WebM')
    await app!.getByLabel('Output format').selectOption('webm')
    await pick(app, acde, clip)
    await pause(1200)
    await app!.getByRole('button', { name: 'Start' }).click()
    await note(acde, 'The bar follows ffmpeg and shows the time left')
    await expect(app!.locator('#jobs')).toContainText('Done', { timeout: 120000 })
    await note(acde, 'Done: holiday.webm')
    await pause(3000)
  })
})
