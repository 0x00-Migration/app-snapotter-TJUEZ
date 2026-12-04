// Recording 3: the added tools (images to PDF, split PDF, trim video, video to GIF) and the picture preview.
import { expect, test } from 'acdev/test'
import { note, pause, pdf, picture, recorded, video } from './helpers.ts'

const tab = (app: any, name: string) => app.getByRole('tab', { name })
async function pick(app: any, acde: any, ...paths: string[]) {
  await acde.chooseFiles(paths)
  await app.getByRole('button', { name: 'Choose files…' }).click()
}

test('demo: preview with the before/after slider', async ({ app, acde }) => {
  const hero = await picture('hero.png', 0)
  await recorded(acde, 'preview', async () => {
    await pause(1000)
    await note(acde, 'Choose a picture, set WebP, and preview before starting')
    await app!.getByLabel('Output format').selectOption('webp')
    await pick(app, acde, hero)
    await pause(1200)
    await app!.getByRole('button', { name: 'Preview the first picture…' }).click()
    const dialog = app!.getByRole('dialog', { name: 'Preview of hero.png' })
    await expect(dialog.getByRole('status')).toContainText('→', { timeout: 30000 })
    await pause(1500)
    const slider = dialog.getByRole('slider', { name: /^Compare/ })
    await slider.focus()
    await note(acde, 'Slide between the original and the result')
    for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) {
      for (let i = 0; i < 6; i++) await app!.press(key)
      await pause(250)
    }
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 12; j++) await app!.press('ArrowRight')
      await pause(250)
    }
    await pause(800)
    await note(acde, 'Try a lower quality: the size is shown at once')
    await dialog.getByLabel('Quality').fill('15')
    await expect(dialog.getByRole('status')).toContainText('→', { timeout: 30000 })
    await pause(2500)
    await dialog.getByRole('button', { name: 'Use this quality' }).click()
    await note(acde, 'The quality goes back into the settings')
    await pause(2000)
  })
})

test('demo: more tools', async ({ app, acde }) => {
  const doc = await pdf('book.pdf', 8, [0.15, 0.45, 0.35])
  const clip = video('trip.mp4', 8, '960x540')
  await recorded(acde, 'tools', async () => {
    await pause(800)
    await note(acde, 'Split PDF: keep pages 6, 2-3')
    await tab(app, 'Split PDF').click()
    await pick(app, acde, doc)
    await pause(800)
    await app!.getByLabel('Pages to keep').fill('6, 2-3')
    await pause(1000)
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(app!.locator('#jobs')).toContainText('3 of 8 pages', { timeout: 30000 })
    await pause(1800)
    await note(acde, 'Video to GIF: 3 seconds, 360 px wide')
    await tab(app, 'Video to GIF').click()
    await pick(app, acde, clip)
    await app!.getByLabel('Start').fill('2')
    await app!.getByLabel('Length (seconds)').fill('3')
    await app!.getByLabel('Width (px)').fill('360')
    await pause(1000)
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(app!.locator('#jobs')).toContainText('trip.gif', { timeout: 60000 })
    await pause(2200)
    await note(acde, 'Trim video: from 1 s to 5 s')
    await tab(app, 'Trim video').click()
    await pick(app, acde, clip)
    await app!.getByLabel('Start').fill('1')
    await app!.getByLabel('End').fill('5')
    await pause(900)
    await app!.getByRole('button', { name: 'Start' }).click()
    await expect(app!.locator('#jobs')).toContainText('trip-trimmed.mp4', { timeout: 60000 })
    await pause(2500)
  })
})
