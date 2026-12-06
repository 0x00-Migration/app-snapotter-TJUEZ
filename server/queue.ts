// Upload storage and the job queue. Everything lives under one data folder:
//   uploads/<id>/<name>   files being uploaded or waiting for a job
//   outputs/<jobId>/<name> results
//   state.json            the job list, so the history survives a restart
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { copyFile, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AudioSettings, type GifSettings, type ImageSettings, type ImagesToPdfSettings, type NumberSettings, type SplitSettings, type TrimSettings, type VideoSettings,
  JobError, compressImage, convertVideo, extractAudio, imagesToPdf, mergePdfs, numberPdf, splitPdf, trimVideo, videoToGif,
} from './convert'
import { MIME, kindOf, outputName, safeName, type FileKind } from './formats'
import { TOOL_TABLE, type Tool } from './tools'

export type { Tool } from './tools'
export type Status = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'removed'

export interface UploadInfo { id: string; name: string; size: number; received: number; kind: FileKind; complete: boolean }

export interface Job {
  id: string
  tool: Tool
  batch: string | null
  label: string
  uploadIds: string[]
  settings: Record<string, unknown>
  status: Status
  progress: number | null
  createdAt: number
  startedAt?: number
  finishedAt?: number
  error?: string
  errorCode?: string
  result?: { name: string; size: number; mime: string; details: Record<string, unknown> }
}

type Listener = (job: Job) => void

export class Store {
  readonly uploads = new Map<string, UploadInfo>()
  readonly jobs = new Map<string, Job>()
  private listeners = new Set<Listener>()
  private running = 0
  private runningVideo = 0
  private controllers = new Map<string, AbortController>()
  private lastEmit = new Map<string, number>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  constructor(readonly dir: string, private readonly options: { concurrency?: number; ffmpeg?: string } = {}) {
    mkdirSync(join(dir, 'uploads'), { recursive: true })
    mkdirSync(join(dir, 'outputs'), { recursive: true })
  }

  // ---- state ----
  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(join(this.dir, 'state.json'), 'utf8')) as { jobs: Job[]; uploads?: UploadInfo[] }
      for (const upload of saved.uploads ?? []) {
        if (upload.complete && existsSync(join(this.dir, 'uploads', upload.id, upload.name))) this.uploads.set(upload.id, upload)
      }
      for (const job of saved.jobs) {
        if (job.status === 'running' || job.status === 'queued') {
          job.status = 'failed'
          job.errorCode = 'interrupted'
          job.error = 'The app was closed while this job was waiting or running. Add it again.'
          job.finishedAt = Date.now()
          job.progress = null
        }
        this.jobs.set(job.id, job)
      }
    } catch (error) {
      // First start: nothing to read. A file that is there but cannot be read is kept under another name, so the next save does not replace it.
      if (existsSync(join(this.dir, 'state.json'))) {
        try {
          await copyFile(join(this.dir, 'state.json'), join(this.dir, `state.damaged-${Date.now()}.json`))
          console.error(`snapotter: state.json could not be read (${(error as Error).message}); a copy is kept as state.damaged-*.json`)
        } catch {
          console.error('snapotter: state.json could not be read and could not be copied', error)
        }
      }
    }
    await this.sweepOutputs()
    await this.sweepUploads()
    // previews are made in a temporary folder; one left by a crash is rubbish
    try {
      for (const entry of await readdir(this.dir)) if (entry.startsWith('preview-')) await rm(join(this.dir, entry), { recursive: true, force: true })
    } catch {
      // nothing to clean
    }
  }

  /** A result folder is only worth keeping while a finished job points at it (a crash can leave half-written ones). */
  private async sweepOutputs(): Promise<void> {
    try {
      for (const entry of await readdir(join(this.dir, 'outputs'))) {
        if (this.jobs.get(entry)?.status !== 'done') await rm(join(this.dir, 'outputs', entry), { recursive: true, force: true })
      }
    } catch {
      // nothing to clean
    }
  }

  /** Delete uploaded files that no job in the history can use any more (half-sent uploads of a closed session, files of done jobs). */
  private async sweepUploads() {
    const wanted = new Set<string>()
    for (const job of this.jobs.values()) if (job.status !== 'done') for (const id of job.uploadIds) wanted.add(id)
    for (const id of [...this.uploads.keys()]) if (!wanted.has(id)) this.uploads.delete(id)
    try {
      for (const entry of await readdir(join(this.dir, 'uploads'))) if (!wanted.has(entry)) await rm(join(this.dir, 'uploads', entry), { recursive: true, force: true })
    } catch {
      // nothing to sweep
    }
  }

  private scheduleSave() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.saveNow()
    }, 300)
  }

  async saveNow(): Promise<void> {
    const body = JSON.stringify({ jobs: [...this.jobs.values()], uploads: [...this.uploads.values()].filter((upload) => upload.complete) })
    const tmp = join(this.dir, 'state.json.tmp')
    await writeFile(tmp, body)
    await rename(tmp, join(this.dir, 'state.json'))
  }

  // ---- events ----
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(job: Job, force = true) {
    const now = Date.now()
    if (!force && now - (this.lastEmit.get(job.id) ?? 0) < 200) return
    this.lastEmit.set(job.id, now)
    for (const listener of this.listeners) listener(structuredClone(job))
  }

  // ---- uploads ----
  uploadPath(id: string): string | null {
    const info = this.uploads.get(id)
    return info ? join(this.dir, 'uploads', id, info.name) : null
  }

  createUpload(name: string, size: number): UploadInfo {
    const clean = safeName(name)
    const id = randomUUID()
    mkdirSync(join(this.dir, 'uploads', id), { recursive: true })
    const info: UploadInfo = { id, name: clean, size, received: 0, kind: kindOf(clean), complete: size === 0 }
    closeSync(openSync(join(this.dir, 'uploads', id, clean), 'w'))
    this.uploads.set(id, info)
    return info
  }

  /** Write one chunk at `offset`. Chunks may be retried: the same offset is simply written again. */
  async writeChunk(id: string, offset: number, bytes: Uint8Array): Promise<UploadInfo> {
    const info = this.uploads.get(id)
    if (!info) throw new JobError('Unknown upload', 'not_found')
    if (!Number.isInteger(offset) || offset < 0 || offset + bytes.length > info.size) throw new JobError('Chunk is outside the announced file size', 'bad_chunk')
    const fd = openSync(this.uploadPath(id)!, 'r+')
    try {
      writeSync(fd, bytes, 0, bytes.length, offset)
    } finally {
      closeSync(fd)
    }
    // `received` counts bytes actually written: a piece far ahead does not make the file look complete
    info.received = this.cover(id, offset, offset + bytes.length)
    info.complete = info.received >= info.size
    return info
  }

  private covered = new Map<string, [number, number][]>()

  /** Add [start, end) to the written ranges of an upload and return how many bytes are covered in all. */
  private cover(id: string, start: number, end: number): number {
    const merged: [number, number][] = []
    for (const [a, b] of [...(this.covered.get(id) ?? []), [start, end] as [number, number]].sort((x, y) => x[0] - y[0])) {
      const last = merged[merged.length - 1]
      if (last && a <= last[1]) last[1] = Math.max(last[1], b)
      else merged.push([a, b])
    }
    this.covered.set(id, merged)
    return merged.reduce((sum, [a, b]) => sum + (b - a), 0)
  }

  async removeUpload(id: string): Promise<void> {
    this.uploads.delete(id)
    this.covered.delete(id)
    await rm(join(this.dir, 'uploads', id), { recursive: true, force: true })
  }

  // ---- jobs ----
  outputPath(job: Job): string | null {
    return job.result ? join(this.dir, 'outputs', job.id, job.result.name) : null
  }

  add(input: { tool: Tool; uploadIds: string[]; settings: Record<string, unknown>; batch?: string | null }): Job {
    const infos = input.uploadIds.map((id) => this.uploads.get(id))
    if (infos.length === 0 || infos.some((info) => !info)) throw new JobError('Upload the file first.', 'bad_input')
    for (const info of infos as UploadInfo[]) if (!info.complete) throw new JobError(`${info.name} has not finished uploading.`, 'bad_input')
    const kinds = (infos as UploadInfo[]).map((info) => info.kind)
    const spec = TOOL_TABLE[input.tool]
    if (!spec) throw new JobError('Unknown tool', 'bad_settings')
    const wanted: FileKind = spec.kind
    if (kinds.some((kind) => kind !== wanted)) {
      const label = { image: 'an image', pdf: 'a PDF', video: 'a video', other: 'a file' }[wanted]
      throw new JobError(`This tool needs ${label}, but the file is not ${label}.`, 'bad_input')
    }
    if (input.tool === 'merge-pdf' && infos.length < 2) throw new JobError('Choose at least two PDF files to merge.', 'bad_settings')
    if (!spec.multi && infos.length !== 1) throw new JobError('This tool takes one file per job.', 'bad_settings')
    const names = (infos as UploadInfo[]).map((info) => info.name)
    const job: Job = {
      id: randomUUID(),
      tool: input.tool,
      batch: input.batch ?? null,
      label: TOOL_TABLE[input.tool].multi && names.length > 1 ? `${names[0]} + ${names.length - 1} more` : names[0],
      uploadIds: input.uploadIds,
      settings: input.settings,
      status: 'queued',
      progress: 0,
      createdAt: Date.now(),
    }
    this.jobs.set(job.id, job)
    this.emit(job)
    this.scheduleSave()
    queueMicrotask(() => this.pump())
    return job
  }

  /** Queue a failed or cancelled job again with the same files and settings; the old entry is replaced by the new one. */
  retry(id: string): Job {
    const old = this.jobs.get(id)
    if (!old) throw new JobError('Unknown job', 'not_found')
    if (old.status !== 'failed' && old.status !== 'cancelled') throw new JobError(`This job is ${old.status}; only a failed or cancelled job can be retried.`, 'bad_state')
    for (const uploadId of old.uploadIds) {
      if (!this.uploads.has(uploadId)) throw new JobError('The file of this job is no longer stored; add it again.', 'bad_input')
    }
    const job = this.add({ tool: old.tool, uploadIds: old.uploadIds, settings: old.settings, batch: old.batch })
    this.jobs.delete(old.id)
    this.emit({ ...old, status: 'removed' as Status })
    this.scheduleSave()
    return job
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id)
    if (!job) return false
    if (job.status === 'queued') {
      this.finish(job, 'cancelled', { error: 'Cancelled', errorCode: 'cancelled' })
      return true
    }
    if (job.status === 'running') {
      this.controllers.get(id)?.abort()
      return true
    }
    return false
  }

  async remove(id: string): Promise<boolean> {
    const job = this.jobs.get(id)
    if (!job) return false
    if (job.status === 'queued' || job.status === 'running') this.cancel(id)
    this.jobs.delete(id)
    this.emit({ ...job, status: 'removed' as Status })
    await rm(join(this.dir, 'outputs', id), { recursive: true, force: true })
    for (const uploadId of job.uploadIds) if (!this.inUse(uploadId)) await this.removeUpload(uploadId)
    this.scheduleSave()
    return true
  }

  private inUse(uploadId: string): boolean {
    return [...this.jobs.values()].some((job) => job.uploadIds.includes(uploadId) && (job.status === 'queued' || job.status === 'running'))
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt)
  }

  /** Resolves when no job is queued or running (used by tests). */
  async idle(): Promise<void> {
    while ([...this.jobs.values()].some((job) => job.status === 'queued' || job.status === 'running')) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  private pump() {
    const limit = this.options.concurrency ?? 2
    for (const job of this.list().reverse()) {
      if (this.running >= limit) return
      if (job.status !== 'queued') continue
      // one video at a time: ffmpeg is the heavy part and the app has 1 GiB for everything
      if (TOOL_TABLE[job.tool].ffmpeg && this.runningVideo >= 1) continue
      void this.run(job)
    }
  }

  private finish(job: Job, status: Status, extra: Partial<Job> = {}) {
    Object.assign(job, extra, { status, finishedAt: Date.now() })
    if (status !== 'done') job.progress = null
    else job.progress = 1
    this.emit(job)
    this.scheduleSave()
  }

  private async run(job: Job) {
    this.running++
    if (TOOL_TABLE[job.tool].ffmpeg) this.runningVideo++
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    job.status = 'running'
    job.startedAt = Date.now()
    job.progress = 0
    this.emit(job)
    const progress = (fraction: number | null) => {
      job.progress = fraction
      this.emit(job, fraction === 1 || fraction === 0)
    }
    try {
      const paths = job.uploadIds.map((id) => this.uploadPath(id)!)
      const names = job.uploadIds.map((id) => this.uploads.get(id)!.name)
      const outDir = join(this.dir, 'outputs', job.id)
      mkdirSync(outDir, { recursive: true })
      let name: string
      let details: Record<string, unknown>
      let outFile: string
      if (job.tool === 'compress-image') {
        const settings = job.settings as unknown as ImageSettings
        const probeFormat = settings.format === 'same' ? extensionFormat(names[0]) : settings.format
        name = outputName(names[0], probeFormat)
        outFile = join(outDir, name)
        const result = await compressImage(paths[0], outFile, settings)
        if (result.format !== probeFormat && settings.format === 'same') {
          // the file's real format differs from its extension: rename the output to match
          const fixed = outputName(names[0], result.format)
          await rename(outFile, join(outDir, fixed))
          name = fixed
        }
        details = { ...result }
      } else if (job.tool === 'merge-pdf') {
        name = outputName(`merged-${names[0]}`, 'pdf')
        outFile = join(outDir, name)
        details = { ...(await mergePdfs(paths.map((path, index) => ({ path, name: names[index] })), outFile, progress)) }
      } else if (job.tool === 'images-to-pdf') {
        name = outputName(names.length > 1 ? `${names[0].replace(/\.[^.]*$/, '')}-and-${names.length - 1}-more` : names[0], 'pdf')
        outFile = join(outDir, name)
        details = { ...(await imagesToPdf(paths.map((path, index) => ({ path, name: names[index] })), outFile, job.settings as unknown as ImagesToPdfSettings, progress)) }
      } else if (job.tool === 'split-pdf') {
        name = outputName(`${names[0].replace(/\.pdf$/i, '')}-pages-${(job.settings as unknown as SplitSettings).ranges.replace(/[^\d,-]/g, '').replace(/,/g, '_')}`, 'pdf')
        outFile = join(outDir, name)
        details = { ...(await splitPdf(paths[0], names[0], outFile, job.settings as unknown as SplitSettings, progress)) }
      } else if (job.tool === 'number-pdf') {
        name = outputName(`${names[0].replace(/\.pdf$/i, '')}-numbered`, 'pdf')
        outFile = join(outDir, name)
        details = { ...(await numberPdf(paths[0], names[0], outFile, job.settings as unknown as NumberSettings, progress)) }
      } else if (job.tool === 'trim-video') {
        const settings = job.settings as unknown as TrimSettings
        name = outputName(`${names[0].replace(/\.[^.]*$/, '')}-trimmed`, settings.format)
        outFile = join(outDir, name)
        details = { ...(await trimVideo(paths[0], outFile, settings, progress, controller.signal, this.options.ffmpeg)) }
      } else if (job.tool === 'video-to-gif') {
        name = outputName(names[0], 'gif')
        outFile = join(outDir, name)
        details = { ...(await videoToGif(paths[0], outFile, job.settings as unknown as GifSettings, progress, controller.signal, this.options.ffmpeg)) }
      } else if (job.tool === 'extract-audio') {
        const settings = job.settings as unknown as AudioSettings
        name = outputName(names[0], settings.format)
        outFile = join(outDir, name)
        details = { ...(await extractAudio(paths[0], outFile, settings, progress, controller.signal, this.options.ffmpeg)) }
      } else {
        const settings = job.settings as unknown as VideoSettings
        name = outputName(names[0], settings.format)
        outFile = join(outDir, name)
        details = { ...(await convertVideo(paths[0], outFile, settings, progress, controller.signal, this.options.ffmpeg)) }
      }
      const ext = name.split('.').pop() ?? ''
      const size = (await stat(join(outDir, name))).size
      job.result = { name, size, mime: MIME[ext === 'jpg' ? 'jpeg' : ext] ?? 'application/octet-stream', details }
      this.finish(job, 'done')
      for (const id of job.uploadIds) if (!this.inUse(id)) await this.removeUpload(id)
    } catch (error) {
      const code = error instanceof JobError ? error.code : 'failed'
      const message = error instanceof Error ? error.message : String(error)
      await rm(join(this.dir, 'outputs', job.id), { recursive: true, force: true })
      this.finish(job, code === 'cancelled' || controller.signal.aborted ? 'cancelled' : 'failed', {
        error: controller.signal.aborted ? 'Cancelled' : message,
        errorCode: controller.signal.aborted ? 'cancelled' : code,
      })
    } finally {
      this.controllers.delete(job.id)
      this.running--
      if (TOOL_TABLE[job.tool].ffmpeg) this.runningVideo--
      this.pump()
    }
  }
}

function extensionFormat(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? 'jpg'
  return ext === 'jpg' || ext === 'jpe' ? 'jpeg' : ext === 'tif' ? 'tiff' : ext
}
