// The page: tools, staged files, the live job list. main.js boots it and registers the assistant's actions.
import { fs } from 'acde:fs'
import { cancelOrRemove, createBatch, createJob, peekJobs, resultUrl, retryJob, subscribe, uploadFile, uploadSource } from './api.js'
import { element, openDialog, showPanel } from './dialogs.js'
import { batchEtaSeconds, etaSeconds, roughDuration } from './eta.js'
import { t, translate } from './i18n.js'
import { MULTI, TOOLS, TOOL_KIND, formatBytes, kindOf, pickerTypes } from './kinds.js'
import { saveToDownloads, saveWithPicker } from './save.js'

const $ = (selector) => document.querySelector(selector)
const jobs = new Map()
const staged = Object.fromEntries(TOOLS.map((tool) => [tool, []]))
let activeTool = 'compress-image'
let counter = 0
let busy = false
let connection = 'connecting'
let drawQueued = false
const watchers = new Set()
// Jobs started with the Start button while "save automatically" was on, and what has been saved to Downloads.
const autoSaveIds = new Set()
const savedNames = new Map()
let jobFilter = 'all'
const AUTO_KEY = 'snapotter.autoSave'
const readAuto = () => {
  try {
    return localStorage.getItem(AUTO_KEY) === '1'
  } catch {
    return false
  }
}

// ---------- settings ----------

// The settings fields of the tools that are not the picture tool: setting name -> the control that holds it.
const FIELDS = {
  'convert-video': { format: '#video-format', quality: '#video-quality' },
  'trim-video': { start: '#trim-start', end: '#trim-end', format: '#trim-format', quality: '#trim-quality' },
  'video-to-gif': { start: '#gif-start', duration: '#gif-duration', width: '#gif-width', fps: '#gif-fps' },
  'extract-audio': { format: '#audio-format', quality: '#audio-quality' },
  'split-pdf': { ranges: '#split-ranges' },
  'number-pdf': { position: '#number-position', start: '#number-start' },
  'images-to-pdf': { pageSize: '#pdfimg-size' },
}

export function readSettings(tool = activeTool) {
  if (tool === 'compress-image') {
    const settings = { format: $('#image-format').value, mode: $('#image-mode').value, quality: Number($('#image-quality').value) || 80 }
    if (settings.mode === 'targetSize') settings.targetSizeKb = Number($('#image-target').value) || 200
    const width = Number($('#image-width').value)
    if (width > 0) settings.maxWidth = width
    return settings
  }
  const fields = FIELDS[tool]
  if (!fields) return {}
  const settings = {}
  for (const [key, selector] of Object.entries(fields)) {
    const value = $(selector).value.trim()
    if (value !== '') settings[key] = value
  }
  if (tool === 'number-pdf') settings.withTotal = $('#number-style').value === 'total'
  return settings
}

/** Set controls from a settings object (used by the assistant's actions). Unknown keys are ignored. */
export function applySettings(tool, settings = {}) {
  const set = (selector, value) => {
    if (value === undefined || value === null) return
    $(selector).value = String(value)
    $(selector).dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (tool === 'compress-image') {
    set('#image-format', settings.format)
    if (settings.targetSizeKb !== undefined && settings.mode === undefined) settings = { ...settings, mode: 'targetSize' }
    set('#image-mode', settings.mode)
    set('#image-quality', settings.quality)
    set('#image-target', settings.targetSizeKb)
    set('#image-width', settings.maxWidth)
    return
  }
  for (const [key, selector] of Object.entries(FIELDS[tool] ?? {})) set(selector, settings[key])
  if (tool === 'number-pdf' && settings.withTotal !== undefined) set('#number-style', settings.withTotal ? 'total' : 'n')
}

function syncImageMode() {
  const target = $('#image-mode').value === 'targetSize'
  for (const id of ['#image-quality', '#image-quality-label']) $(id).hidden = target
  for (const id of ['#image-target', '#image-target-label']) $(id).hidden = !target
}

// ---------- tools and staged files ----------

export const getTool = () => activeTool

export function setTool(tool) {
  if (!TOOLS.includes(tool)) throw new Error(`unknown tool ${tool}`)
  activeTool = tool
  for (const tab of document.querySelectorAll('.tabs [role=tab]')) {
    const on = tab.dataset.tool === tool
    tab.setAttribute('aria-selected', String(on))
    tab.tabIndex = on ? 0 : -1
    // in a narrow window the tabs scroll sideways: keep the open one in view
    if (on) tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  for (const panel of document.querySelectorAll('.panel[data-tool]')) panel.hidden = panel.dataset.tool !== tool
  $('#drop-text').textContent = t(`drop_${TOOL_KIND[tool]}`)
  drawStaged()
}

export const stagedFiles = (tool = activeTool) => staged[tool].map(({ name, size, kind, state }) => ({ name, size, kind, state }))

function say(text) {
  $('#message').textContent = text
}

/** Add files (File objects, or {name,size,read} sources) to the current tool; wrong kinds are refused with a note. */
export function stage(sources, tool = activeTool) {
  const wanted = TOOL_KIND[tool]
  let refused = 0
  for (const source of sources) {
    const kind = kindOf(source.name)
    if (kind !== wanted) {
      refused++
      continue
    }
    staged[tool].push({ key: ++counter, name: source.name, size: source.size, kind, source, state: 'ready', progress: 0 })
  }
  if (refused) say(t('refused', { n: refused, kind: t(`kind_${wanted}`) }))
  else say('')
  if (tool === activeTool) drawStaged()
  return { added: sources.length - refused, refused }
}

const fileSource = (file) => ({ name: file.name, size: file.size, file })

/** A file inside a folder the app may use (Documents, Pictures, Videos, Downloads), read with acde:fs. */
export async function sourceFromRoot(root, path) {
  if (root === 'samples') return sampleSource(path)
  const { size } = await fs.readRange(root, path, 0, 1)
  return {
    name: path.split('/').pop(),
    size,
    read: async (offset, length) => (await fs.readRange(root, path, offset, length)).data,
  }
}

function drawStaged() {
  const list = $('#staged')
  const items = staged[activeTool]
  list.replaceChildren(
    ...items.map((item, index) => {
      const li = document.createElement('li')
      li.className = `file${item.state === 'error' ? ' bad' : ''}`
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = item.name
      name.title = item.name
      const size = document.createElement('span')
      size.className = 'size'
      size.textContent = item.state === 'uploading' ? t('uploading', { percent: Math.round(item.progress * 100) }) : item.state === 'error' ? item.error : formatBytes(item.size)
      li.append(name, size)
      if (MULTI.has(activeTool)) {
        li.append(
          button(t('moveUp'), '↑', () => move(index, -1), index === 0 || busy),
          button(t('moveDown'), '↓', () => move(index, 1), index === items.length - 1 || busy),
        )
      }
      li.append(button(t('removeFile', { name: item.name }), '✕', () => removeStaged(item.key), busy))
      return li
    }),
  )
  $('#staged-empty').hidden = items.length > 0
  $('#start').disabled = busy || items.length === 0 || (activeTool === 'merge-pdf' && items.length < 2)
  $('#clear-staged').disabled = busy || items.length === 0
  $('#start').textContent = activeTool === 'merge-pdf' ? t('startMerge') : activeTool === 'images-to-pdf' ? t('startImagesPdf') : items.length > 1 ? t('startMany', { n: items.length }) : t('start')
}

// A progress bar: role=progressbar with its value for assistive tools, and a fill that is drawn the same everywhere.
function makeBar(label, percent, valueText) {
  const bar = document.createElement('div')
  bar.className = percent == null ? 'bar indeterminate' : 'bar'
  bar.setAttribute('role', 'progressbar')
  bar.setAttribute('aria-label', label)
  bar.setAttribute('aria-valuemin', '0')
  bar.setAttribute('aria-valuemax', '100')
  if (percent != null) bar.setAttribute('aria-valuenow', String(percent))
  bar.setAttribute('aria-valuetext', valueText)
  const fill = document.createElement('span')
  fill.style.width = percent == null ? '35%' : `${percent}%`
  bar.append(fill)
  return bar
}

function button(label, text, onClick, disabled = false, className = 'icon') {
  const node = document.createElement('button')
  node.type = 'button'
  node.className = className
  node.textContent = text
  node.setAttribute('aria-label', label)
  node.title = label
  node.disabled = disabled
  node.addEventListener('click', onClick)
  return node
}

function move(index, delta) {
  const list = staged[activeTool]
  const to = index + delta
  if (to < 0 || to >= list.length) return
  ;[list[index], list[to]] = [list[to], list[index]]
  drawStaged()
}

function removeStaged(key) {
  staged[activeTool] = staged[activeTool].filter((item) => item.key !== key)
  drawStaged()
}

export function clearStaged() {
  staged[activeTool] = []
  say('')
  drawStaged()
}

/** The sample files bundled with the app, as {name,size,kind}. */
async function listSamples() {
  const response = await fetch('/api/samples')
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()).samples
}

async function sampleSource(name) {
  const response = await fetch(`/api/samples/${encodeURIComponent(name)}`)
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  return fileSource(new File([await response.blob()], name))
}

/** Adds the bundled samples of the kind the open tool takes (for a machine that has no files of its own). */
export async function addSamples() {
  try {
    const wanted = TOOL_KIND[activeTool]
    const names = (await listSamples()).filter((sample) => sample.kind === wanted).map((sample) => sample.name)
    if (names.length === 0) {
      say(t('samplesNone', { kind: t(`kind_${wanted}`) }))
      return { added: 0 }
    }
    const result = stage(await Promise.all(names.map(sampleSource)))
    say(t('samplesAdded', { n: result.added }))
    return result
  } catch (error) {
    say(t('pickFailed', { reason: error.message }))
    return { added: 0 }
  }
}

async function chooseFiles() {
  try {
    if (window.showOpenFilePicker) {
      const handles = await window.showOpenFilePicker({ multiple: true, types: pickerTypes(activeTool) })
      stage(await Promise.all(handles.map(async (handle) => fileSource(await handle.getFile()))))
    } else {
      $('#file-input').click()
    }
  } catch (error) {
    if (error?.name !== 'AbortError') say(t('pickFailed', { reason: error.message }))
  }
}

async function filesFromDrop(event) {
  const items = [...(event.dataTransfer?.items ?? [])].filter((item) => item.kind === 'file')
  const files = []
  for (const item of items) {
    try {
      const handle = await item.getAsFileSystemHandle?.()
      if (handle?.kind === 'file') files.push(await handle.getFile())
      else if (!handle) files.push(item.getAsFile())
    } catch {
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  return files.filter(Boolean)
}

// ---------- preview of the first picture ----------

const MAX_PREVIEW = 32 * 1024 * 1024

async function bytesOf(item) {
  const { source, size } = item
  if (source.file) return new Uint8Array(await source.file.arrayBuffer())
  const out = new Uint8Array(size)
  for (let offset = 0; offset < size; ) {
    const piece = new Uint8Array(await source.read(offset, Math.min(8 * 1024 * 1024, size - offset)))
    out.set(piece, offset)
    offset += piece.length
  }
  return out
}

/**
 * Ask the backend for the picture as it would be saved with these settings; resolves the result with both sizes.
 * A request that has not finished after 20 s is dropped and sent again (twice at most), so the window never waits for ever.
 */
async function renderPreview(bytes, settings) {
  const query = new URLSearchParams(Object.entries(settings).map(([key, value]) => [key, String(value)]))
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    try {
      const response = await fetch(`/api/preview?${query}`, { method: 'POST', body: bytes, signal: controller.signal })
      if (!response.ok) throw Object.assign(new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`), { final: true })
      const number = (name) => Number(response.headers.get(name))
      const type = response.headers.get('content-type') ?? 'image/png'
      return {
        blob: new Blob([await response.arrayBuffer()], { type }),
        before: number('x-input-bytes'),
        after: number('x-output-bytes'),
        width: number('x-width'),
        height: number('x-height'),
        format: response.headers.get('x-format') ?? '',
        note: decodeURIComponent(response.headers.get('x-note') ?? ''),
      }
    } catch (error) {
      if (error.final) throw error
      lastError = error.name === 'AbortError' ? new Error('the preview took too long') : error
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError
}

/** The preview window: the first staged picture, original and result stacked behind one slider. */
export async function openPreview() {
  const item = staged['compress-image'][0]
  if (!item) return say(t('previewNeedsFile'))
  if (item.size > MAX_PREVIEW) return say(t('previewTooLarge'))
  say('')
  let bytes
  try {
    bytes = await bytesOf(item)
  } catch (error) {
    return say(t('previewFailed', { reason: error.message }))
  }
  const original = URL.createObjectURL(new Blob([bytes]))
  let current = null
  await showPanel({
    title: t('previewTitle', { name: item.name }),
    className: 'preview-dialog',
    build(root, close, helpers) {
      const alt = (what) => t('previewAlt', { what, name: item.name })
      const before = element('img', { className: 'layer', src: original, alt: alt(t('previewOriginal')) })
      const after = element('img', { className: 'layer top', alt: alt(t('previewResult')) })
      const stage = element('div', { className: 'compare' }, before, after)
      const labels = element('div', { className: 'compare-labels' }, element('span', { textContent: t('previewOriginal') }), element('span', { textContent: t('previewResult') }))
      const slider = element('input', { type: 'range', min: '0', max: '100', value: '50', id: 'compare-slider' })
      slider.setAttribute('aria-label', t('previewSlider'))
      const cut = () => {
        stage.style.setProperty('--cut', `${slider.value}%`)
        slider.setAttribute('aria-valuetext', `${slider.value}% ${t('previewOriginal')}`)
      }
      slider.addEventListener('input', cut)
      slider.addEventListener('change', cut)
      cut()

      const base = readSettings('compress-image')
      const row = element('div', { className: 'row preview-quality' })
      const quality = element('input', { type: 'number', min: '1', max: '100', step: '1', value: String(base.quality), id: 'preview-quality' })
      quality.inputMode = 'numeric'
      quality.setAttribute('aria-label', t('previewQuality'))
      const use = element('button', { type: 'button', textContent: t('previewUse'), className: 'primary' })
      if (base.mode === 'quality') row.append(element('label', { htmlFor: 'preview-quality', textContent: t('previewQuality') }), quality, use)

      let version = 0
      const render = async () => {
        const mine = ++version
        helpers.setStatus(t('previewWorking'))
        try {
          const settings = { ...base, quality: Math.min(100, Math.max(1, Number(quality.value) || base.quality)) }
          const result = await renderPreview(bytes, settings)
          if (mine !== version) return
          if (current) URL.revokeObjectURL(current)
          current = URL.createObjectURL(result.blob)
          after.src = current
          const saved = result.before > 0 ? Math.round((1 - result.after / result.before) * 100) : 0
          helpers.setStatus(
            t('previewStats', { before: formatBytes(result.before), after: formatBytes(result.after), saved: saved >= 0 ? `−${Math.min(99, saved)}%` : `+${-saved}%`, format: result.format.toUpperCase(), width: result.width, height: result.height }) +
              (result.note ? ` · ${result.note}` : ''),
          )
        } catch (error) {
          if (mine === version) helpers.setStatus(t('previewFailed', { reason: error.message }))
        }
      }
      let timer = null
      const requote = () => {
        clearTimeout(timer)
        timer = setTimeout(render, 350)
      }
      quality.addEventListener('input', requote)
      quality.addEventListener('change', requote)
      use.addEventListener('click', () => {
        applySettings('compress-image', { quality: Math.min(100, Math.max(1, Number(quality.value) || base.quality)) })
        close()
      })
      helpers.onClose(() => clearTimeout(timer))
      root.append(stage, labels, slider, row)
      render()
    },
  })
  URL.revokeObjectURL(original)
  if (current) URL.revokeObjectURL(current)
}

// ---------- starting jobs ----------

/**
 * Upload the given sources, then queue the jobs; resolves with the created jobs. `sources` are File-like
 * ({name,size,file}) or {name,size,read} objects. `progress(index, fraction)` reports each upload.
 */
export async function submit(tool, sources, settings, progress = () => {}) {
  const ids = []
  for (const [index, source] of sources.entries()) {
    const info = source.file
      ? await uploadFile(source.file, (p) => progress(index, p))
      : await uploadSource(source, (p) => progress(index, p))
    ids.push(info.id)
  }
  const created =
    MULTI.has(tool)
      ? [await createJob(tool, ids, settings)]
      : (await createBatch(tool, ids, settings, ids.length > 1 ? `batch-${Date.now().toString(36)}` : undefined)).jobs
  for (const job of created) jobs.set(job.id, job)
  scheduleDraw()
  return created
}

/** Start the staged files of a tool (what the Start button does). Resolves with the jobs that were created. */
export async function start(tool = activeTool, settings = readSettings(tool)) {
  const items = staged[tool]
  if (busy || items.length === 0) return []
  if (tool === 'merge-pdf' && items.length < 2) {
    say(t('needTwoPdfs'))
    return []
  }
  if (tool === 'split-pdf' && !String(settings.ranges ?? '').trim()) {
    say(t('needRanges'))
    return []
  }
  busy = true
  drawStaged()
  let current = null
  try {
    const created = await submit(
      tool,
      items.map((item) => item.source),
      settings,
      (index, fraction) => {
        if (current !== items[index]) {
          if (current) current.state = 'ready'
          current = items[index]
          current.state = 'uploading'
        }
        current.progress = fraction
        drawStaged()
      },
    )
    staged[tool] = []
    say(t('queued', { n: created.length }))
    if ($('#auto-save').checked) {
      for (const job of created) autoSaveIds.add(job.id)
      for (const job of created) void maybeAutoSave(jobs.get(job.id) ?? job)
    }
    return created
  } catch (error) {
    if (current) {
      current.state = 'error'
      current.error = t('uploadFailed', { reason: error.message })
    }
    say(t('startFailed', { reason: error.message }))
    throw error
  } finally {
    busy = false
    drawStaged()
  }
}

// ---------- the job list ----------

const FINISHED = ['done', 'failed', 'cancelled']

/**
 * Resolve with the final state of the given jobs once they have all finished. `onProgress(percent, text)` is told
 * the mean progress as it moves; aborting `signal` cancels the jobs that are still going.
 */
export function waitForJobs(ids, { signal, onProgress } = {}) {
  return new Promise((resolve) => {
    const check = () => {
      const now = ids.map((id) => jobs.get(id))
      const known = now.filter(Boolean)
      const mean = known.reduce((sum, job) => sum + (FINISHED.includes(job.status) ? 1 : (job.progress ?? 0)), 0) / ids.length
      onProgress?.(Math.round(mean * 100), `${known.filter((job) => FINISHED.includes(job.status)).length} of ${ids.length} finished`)
      if (known.length === ids.length && known.every((job) => FINISHED.includes(job.status))) {
        watchers.delete(check)
        signal?.removeEventListener('abort', abort)
        resolve(known)
      }
    }
    const abort = () => {
      for (const id of ids) if (!FINISHED.includes(jobs.get(id)?.status)) cancelOrRemove(id).catch(() => {})
    }
    signal?.addEventListener('abort', abort, { once: true })
    watchers.add(check)
    check()
  })
}

export const getJobs = () => [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt)

const clock = (seconds) => {
  const whole = Math.round(seconds)
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const sec = String(whole % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

function describe(job) {
  const r = job.result
  if (!r) return ''
  const d = r.details
  if (job.tool === 'compress-image') {
    // 99.7% saved reads as 99%, not as a rounded-up "−100%" that would mean the file vanished
    const saved = d.inputBytes > 0 ? Math.min(99, Math.round((1 - d.outputBytes / d.inputBytes) * 100)) : 0
    return t('imageDone', { name: r.name, before: formatBytes(d.inputBytes), after: formatBytes(d.outputBytes), saved: saved >= 0 ? `−${saved}%` : `+${-saved}%`, width: d.width, height: d.height }) + (d.note ? ` · ${d.note}` : '')
  }
  if (job.tool === 'merge-pdf') return t('pdfDone', { name: r.name, files: d.inputs.length, pages: d.pages, size: formatBytes(r.size) })
  if (job.tool === 'images-to-pdf') return t('imagesPdfDone', { name: r.name, pages: d.pages, size: formatBytes(r.size) })
  if (job.tool === 'split-pdf') return t('splitDone', { name: r.name, pages: d.pages, source: d.sourcePages, size: formatBytes(r.size) })
  if (job.tool === 'number-pdf') return t('numberDone', { name: r.name, pages: d.pages, first: d.firstNumber, size: formatBytes(r.size) })
  const length = d.seconds != null ? clock(d.seconds) : '?'
  if (job.tool === 'trim-video') return t('trimDone', { name: r.name, length, before: formatBytes(d.inputBytes), size: formatBytes(d.outputBytes), width: d.width ?? '?', height: d.height ?? '?' })
  if (job.tool === 'video-to-gif') return t('gifDone', { name: r.name, frames: d.frames ?? '?', width: d.width, height: d.height, before: formatBytes(d.inputBytes), size: formatBytes(d.outputBytes) })
  if (job.tool === 'extract-audio') return t('audioDone', { name: r.name, length, before: formatBytes(d.inputBytes), size: formatBytes(d.outputBytes) })
  return t('videoDone', { name: r.name, size: formatBytes(d.outputBytes), before: formatBytes(d.inputBytes), width: d.width ?? '?', height: d.height ?? '?' })
}

export function percent(job) {
  return job.progress == null ? null : Math.round(job.progress * 100)
}

const etaText = (seconds) => {
  if (seconds == null) return ''
  const { unit, value } = roughDuration(seconds)
  return t('etaLeft', { value, unit: t(`unit_${unit}`) })
}

function jobNode(job) {
  const li = document.createElement('li')
  li.className = 'job'
  li.dataset.status = job.status
  li.dataset.jobId = job.id
  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.className = 'title'
  title.textContent = job.label
  title.title = job.label
  const tag = document.createElement('span')
  tag.className = 'tag'
  const p = percent(job)
  tag.textContent = job.status === 'running' && p != null ? `${t('status_running')} ${p}%` : t(`status_${job.status}`)
  const eta = etaText(etaSeconds(job))
  head.append(title, tag)
  li.append(head)
  const kindLabel = document.createElement('span')
  kindLabel.className = 'detail'
  kindLabel.textContent = t(`tool_${job.tool}`)
  li.append(kindLabel)
  if (job.status === 'running' || job.status === 'queued') {
    const bar = makeBar(t('progressOf', { name: job.label }), p, p != null ? `${p}%` : t('status_running'))
    li.append(bar)
    if (eta) {
      const left = document.createElement('span')
      left.className = 'detail eta'
      left.textContent = eta
      li.append(left)
    }
  }
  if (job.status === 'done') {
    const detail = document.createElement('span')
    detail.className = 'detail'
    detail.textContent = describe(job)
    li.append(detail)
    if (savedNames.has(job.id)) {
      const saved = document.createElement('span')
      saved.className = 'detail saved'
      saved.textContent = t('savedAsName', { name: savedNames.get(job.id) })
      li.append(saved)
    }
    if ((job.tool === 'compress-image' || job.tool === 'video-to-gif') && job.result.size < 20 * 1024 * 1024) {
      const img = document.createElement('img')
      img.src = resultUrl(job.id)
      img.alt = t('previewOf', { name: job.result.name })
      img.className = 'thumb'
      img.loading = 'lazy'
      li.append(img)
    }
  }
  if (job.error && job.status !== 'cancelled') {
    const error = document.createElement('span')
    error.className = 'error'
    error.textContent = job.error
    error.setAttribute('role', 'alert')
    li.append(error)
  }
  const actions = document.createElement('div')
  actions.className = 'actions'
  if (job.status === 'running' || job.status === 'queued') {
    actions.append(button(t('cancelJob', { name: job.label }), t('cancel'), () => cancelOrRemove(job.id).catch(report), false, ''))
  } else {
    if (job.status === 'done') {
      actions.append(
        button(t('saveAsLabel', { name: job.result.name }), t('saveAs'), () => save(job, 'picker'), false, ''),
        button(t('saveDownloadsLabel', { name: job.result.name }), t('saveDownloads'), () => save(job, 'downloads'), false, ''),
      )
    }
    if (job.status === 'failed' || job.status === 'cancelled') {
      actions.append(button(t('retryJobLabel', { name: job.label }), t('retry'), () => retry(job.id).catch(report), false, ''))
    }
    actions.append(button(t('removeJob', { name: job.label }), t('remove'), () => cancelOrRemove(job.id).then(() => (jobs.delete(job.id), scheduleDraw())).catch(report), false, ''))
  }
  li.append(actions)
  return li
}

const report = (error) => say(error?.message ?? String(error))

export async function save(job, how) {
  try {
    const name = how === 'downloads' ? await saveToDownloads(job) : await saveWithPicker(job)
    if (name) say(t(how === 'downloads' ? 'savedDownloads' : 'saved', { name }))
    return name
  } catch (error) {
    say(t('saveFailed', { reason: error.message }))
    throw error
  }
}

/** Queue a failed or cancelled job again (the files are still stored). Resolves with the new job. */
export async function retry(id) {
  const job = await retryJob(id)
  jobs.delete(id)
  jobs.set(job.id, job)
  scheduleDraw()
  return job
}

async function maybeAutoSave(job) {
  if (job.status === 'removed') {
    autoSaveIds.delete(job.id)
    return
  }
  if (job.status !== 'done' || !autoSaveIds.has(job.id)) return
  autoSaveIds.delete(job.id)
  try {
    const name = await saveToDownloads(job)
    savedNames.set(job.id, name)
    say(t('autoSaved', { name }))
  } catch (error) {
    say(t('saveFailed', { reason: error.message }))
  }
  scheduleDraw()
}

export const setAutoSave = (on) => {
  $('#auto-save').checked = Boolean(on)
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0')
  } catch {}
}

export const setFilter = (value) => {
  jobFilter = value
  $('#job-filter').value = value
  scheduleDraw()
}

const FILTERS = {
  all: () => true,
  active: (job) => job.status === 'queued' || job.status === 'running',
  done: (job) => job.status === 'done',
  failed: (job) => job.status === 'failed' || job.status === 'cancelled',
}

function draw() {
  drawQueued = false
  const everything = getJobs()
  const list = everything.filter(FILTERS[jobFilter] ?? FILTERS.all)
  $('#jobs-empty').hidden = everything.length > 0
  $('#jobs-nomatch').hidden = everything.length === 0 || list.length > 0
  // jobs of one batch sit together under a heading with an overall bar
  const batches = new Map()
  for (const job of list) if (job.batch) (batches.get(job.batch) ?? batches.set(job.batch, []).get(job.batch)).push(job)
  for (const group of batches.values()) group.sort((a, b) => a.createdAt - b.createdAt || a.label.localeCompare(b.label))
  const nodes = []
  const shown = new Set()
  for (const job of list) {
    const group = job.batch ? batches.get(job.batch) : null
    if (!group || group.length < 2) {
      nodes.push(jobNode(job))
      continue
    }
    if (shown.has(job.batch)) continue
    shown.add(job.batch)
    nodes.push(batchNode(job.batch, group))
  }
  $('#jobs').replaceChildren(...nodes)
  const count = (status) => everything.filter((job) => job.status === status).length
  $('#jobs-summary').textContent = everything.length
    ? t('summary', { running: count('running'), queued: count('queued'), done: count('done'), failed: count('failed') + count('cancelled') })
    : ''
  $('#clear-finished').disabled = !everything.some((job) => FINISHED.includes(job.status))
}

function batchNode(id, group) {
  const li = document.createElement('li')
  li.className = 'job batch'
  li.dataset.batch = id
  const finished = group.filter((job) => ['done', 'failed', 'cancelled'].includes(job.status)).length
  const mean = group.reduce((sum, job) => sum + (['done', 'failed', 'cancelled'].includes(job.status) ? 1 : (job.progress ?? 0)), 0) / group.length
  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.className = 'title'
  title.textContent = t('batchTitle', { n: group.length })
  const tag = document.createElement('span')
  tag.className = 'tag'
  const batchEta = etaText(batchEtaSeconds(group))
  tag.textContent = t('batchCount', { done: finished, total: group.length }) + (batchEta ? ` · ${batchEta}` : '')
  head.append(title, tag)
  const bar = makeBar(t('batchProgress'), Math.round(mean * 100), `${Math.round(mean * 100)}%`)
  const inner = document.createElement('ul')
  inner.className = 'job-list'
  inner.append(...group.map(jobNode))
  li.append(head, bar, inner)
  return li
}

function scheduleDraw() {
  if (drawQueued) return
  drawQueued = true
  requestAnimationFrame(draw)
}

export async function clearFinishedNow() {
  const finished = getJobs().filter((job) => FINISHED.includes(job.status))
  for (const job of finished) {
    await cancelOrRemove(job.id).catch(() => {})
    jobs.delete(job.id)
  }
  scheduleDraw()
  return finished.length
}

export const connected = () => connection === 'open'

async function clearFinished() {
  const finished = getJobs().filter((job) => FINISHED.includes(job.status))
  if (!finished.length) return
  const answer = await openDialog({ title: t('clearTitle'), body: t('clearBody', { n: finished.length }), confirmLabel: t('remove'), danger: true })
  if (answer) await clearFinishedNow()
}

function showConnection() {
  $('#connection').textContent = connection === 'open' ? t('connected') : connection === 'retry' ? t('reconnecting') : t('connecting')
}

// ---------- boot ----------

export function boot() {
  translate()
  for (const tab of document.querySelectorAll('.tabs [role=tab]')) {
    tab.addEventListener('click', () => setTool(tab.dataset.tool))
    tab.addEventListener('keydown', (event) => {
      const index = TOOLS.indexOf(tab.dataset.tool)
      const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null
      if (next === null) return
      const target = document.querySelector(`.tabs [data-tool="${TOOLS[(next + TOOLS.length) % TOOLS.length]}"]`)
      setTool(target.dataset.tool)
      target.focus()
    })
  }
  $('#image-mode').addEventListener('change', syncImageMode)
  $('#preview').addEventListener('click', () => void openPreview())
  $('#choose').addEventListener('click', chooseFiles)
  $('#samples').addEventListener('click', () => void addSamples())
  $('#file-input').addEventListener('change', (event) => {
    stage([...event.target.files].map(fileSource))
    event.target.value = ''
  })
  $('#start').addEventListener('click', () => start().catch(() => {}))
  $('#clear-staged').addEventListener('click', clearStaged)
  $('#clear-finished').addEventListener('click', clearFinished)
  const drop = $('#drop')
  addEventListener('dragover', (event) => {
    event.preventDefault()
    drop.classList.add('over')
  })
  addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) drop.classList.remove('over')
  })
  addEventListener('drop', async (event) => {
    event.preventDefault()
    drop.classList.remove('over')
    stage((await filesFromDrop(event)).map(fileSource))
  })
  $('#job-filter').addEventListener('change', (event) => setFilter(event.target.value))
  $('#auto-save').checked = readAuto()
  $('#auto-save').addEventListener('change', (event) => setAutoSave(event.target.checked))
  syncImageMode()
  setTool('compress-image')
  showConnection()
  subscribe({
    onSnapshot(list) {
      jobs.clear()
      for (const job of list) jobs.set(job.id, job)
      scheduleDraw()
      for (const watcher of watchers) watcher()
    },
    onJob: applyJob,
    onState(state) {
      connection = state
      showConnection()
    },
  })
  keepUpWhileBusy()
  draw()
}

function applyJob(job) {
  if (job.status === 'removed') jobs.delete(job.id)
  else jobs.set(job.id, job)
  scheduleDraw()
  void maybeAutoSave(job)
  for (const watcher of watchers) watcher(job)
}

// The live stream can stall without closing (the runtime sometimes does not deliver what was sent). While a job is
// waiting or running, the list is also asked for every 2 seconds, so the window never stays behind for long.
function keepUpWhileBusy() {
  let asking = false
  setInterval(async () => {
    if (asking || ![...jobs.values()].some((job) => !FINISHED.includes(job.status))) return
    asking = true
    try {
      const list = await peekJobs()
      for (const job of list) {
        const known = jobs.get(job.id)
        if (!known || known.status !== job.status || known.progress !== job.progress || known.finishedAt !== job.finishedAt) applyJob(job)
      }
      const listed = new Set(list.map((job) => job.id))
      for (const job of [...jobs.values()]) if (!listed.has(job.id)) applyJob({ ...job, status: 'removed' })
    } catch {
      // no answer this time; the stream or the next look catches up
    } finally {
      asking = false
    }
  }, 2000)
}
