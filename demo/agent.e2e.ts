// Recording 2: the assistant's way in. Every step below is an action call, exactly as `acdev action` makes it, while the
// window shows what the app does. The calls are scripted here (no language model is involved); the note at the bottom
// of the window says which action is running.
import { test } from 'acdev/test'
import { note, pause, picture, pdf, putFile, recorded, video } from './helpers.ts'

async function call(acde: any, name: string, args: Record<string, unknown>, summarize: (output: any) => string) {
  await note(acde, `总管 → ${name}\n${JSON.stringify(args).slice(0, 150)}`)
  await pause(1800)
  const answer = await acde.action('snapotter', name, args)
  if (!answer.ok) throw new Error(`${name} failed: ${JSON.stringify(answer)}`)
  await note(acde, `${name} ✓\n${summarize(answer.output)}`)
  await pause(2800)
  return answer.output
}

test('demo: the assistant converts, merges and reports', async ({ acde }) => {
  const heroes = [['hero.png', 0], ['hero-green.png', 100], ['hero-blue.png', 200], ['hero-violet.png', 270]] as const
  for (const [name, hue] of heroes) await putFile(acde, 'pictures', `trip/${name}`, await picture(name, hue))
  await putFile(acde, 'documents', 'contract-a.pdf', await pdf('contract-a.pdf', 3, [0.8, 0.2, 0.2]))
  await putFile(acde, 'documents', 'contract-b.pdf', await pdf('contract-b.pdf', 2, [0.2, 0.4, 0.8]))
  await putFile(acde, 'videos', 'holiday.mp4', video('holiday.mp4', 10))
  await recorded(acde, 'agent', async () => {
    await pause(1500)
    await call(acde, 'list_files', { root: 'pictures', path: 'trip' }, (o) => o.entries.map((e: any) => `${e.name} (${e.kind})`).join('\n'))
    await call(
      acde,
      'convert_batch',
      { tool: 'compress-image', files: heroes.map(([name]) => ({ root: 'pictures', path: `trip/${name}` })), format: 'webp', quality: 70, maxWidth: 256 },
      (o) => `${o.jobs.length} files done, saved to Downloads`,
    )
    await call(acde, 'merge_pdfs', { files: [{ root: 'documents', path: 'contract-b.pdf' }, { root: 'documents', path: 'contract-a.pdf' }] }, (o) => `${o.details?.pages ?? '?'} pages → ${o.savedAs}`)
    await call(acde, 'convert_video', { root: 'videos', path: 'holiday.mp4', format: 'webm', quality: 'small' }, (o) => `${o.name}: ${o.outputBytes} bytes, saved as ${o.savedAs}`)
    await call(acde, 'split_pdf', { root: 'documents', path: 'contract-a.pdf', ranges: '3,1' }, (o) => `${o.details?.pages} of ${o.details?.sourcePages} pages → ${o.savedAs}`)
    await call(acde, 'video_to_gif', { root: 'videos', path: 'holiday.mp4', start: 2, duration: 3, width: 320 }, (o) => `${o.details?.frames} frames, ${o.outputBytes} bytes → ${o.savedAs}`)
    await call(acde, 'list_jobs', { status: 'done' }, (o) => `${o.jobs.length} finished jobs`)
    await call(acde, 'list_files', { root: 'downloads' }, (o) => o.entries.map((e: any) => e.name).join('\n'))
  })
})
