// Answers the actions declared in acde.config.jsonc (list in action-defs.js) for the assistant (总管).
// Every handler goes through the same functions as the buttons do, so what the assistant does is also visible in the window.
import { fs } from 'acde:fs'
import { cancelOrRemove } from './api.js'
import { ACTIONS } from './action-defs.js'
import * as app from './app.js'
import { etaSeconds } from './eta.js'
import { TOOL_KIND, kindOf } from './kinds.js'
import { saveToDownloads } from './save.js'

const typeOf = (value) => (Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value)
const matches = (value, type) => {
  const actual = typeOf(value)
  return actual === type || (type === 'number' && actual === 'integer')
}

const numeric = (types) => types?.some((type) => type === 'number' || type === 'integer')

// Turns numeric strings into numbers wherever the schema allows a number ("80" -> 80), as the declared schemas permit both.
export function coerce(schema, value) {
  if (typeof value === 'string' && value.trim() !== '' && numeric([].concat(schema.type ?? []))) {
    const number = Number(value)
    return Number.isFinite(number) ? number : value
  }
  if (Array.isArray(value) && schema.items) return value.map((item) => coerce(schema.items, item))
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, schema.properties[key] ? coerce(schema.properties[key], item) : item]))
  }
  return value
}

// Arguments are untrusted input: checks types, required fields, unknown fields, lengths and enums.
// A text value where a number or text may both stand ("high" for a video's quality) is left alone.
export function validate(schema, value, path = 'arguments') {
  const types = schema.type === undefined ? null : [].concat(schema.type)
  if (typeof value === 'string' && numeric(types) && !types.includes('string')) return `${path} must be a number`
  if (types && !types.some((type) => matches(value, type))) return `${path} must be ${types.join(' or ')}`
  if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.join(', ')}`
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) return `${path} is too short`
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${path} is too long (at most ${schema.maxLength} characters)`
  }
  if (typeof value === 'number' && !Number.isNaN(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} must be at least ${schema.minimum}`
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} must be at most ${schema.maximum}`
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${path} needs at least ${schema.minItems} items`
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${path} has too many items (at most ${schema.maxItems})`
    if (schema.items) {
      for (const [index, item] of value.entries()) {
        const problem = validate(schema.items, item, `${path}[${index}]`)
        if (problem) return problem
      }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && (schema.properties || schema.additionalProperties !== undefined)) {
    for (const key of schema.required ?? []) if (value[key] === undefined) return `${path}.${key} is required`
    for (const [key, item] of Object.entries(value)) {
      const sub = schema.properties?.[key]
      if (sub) {
        if (item === undefined) continue
        const problem = validate(sub, item, `${path}.${key}`)
        if (problem) return problem
      } else if (schema.additionalProperties === false) return `${path}.${key} is not a known argument`
    }
  }
  return null
}

const failure = (code, message) => ({ error: { code, message } })
const bad = (message) => Object.assign(new Error(message), { code: 'bad_args' })

function describe(error) {
  const message = error?.message ?? String(error)
  if (error?.code) return failure(error.code, message)
  if (/not found|no such file|ENOENT/i.test(message)) return failure('not_found', message)
  return failure('failed', message)
}

const cleanPath = (path) => {
  const parts = String(path).split('/').filter((part) => part && part !== '.')
  if (parts.includes('..')) throw bad('path must stay inside the folder')
  return parts.join('/')
}

const summary = (job) => ({
  jobId: job.id,
  tool: job.tool,
  label: job.label,
  status: job.status,
  progress: app.percent(job),
  ...(etaSeconds(job) != null ? { etaSeconds: Math.round(etaSeconds(job)) } : {}),
  ...(job.batch ? { batch: job.batch } : {}),
  ...(job.result ? { name: job.result.name, outputBytes: job.result.size } : {}),
  ...(job.error ? { error: job.error } : {}),
})

// What a conversion action returns for a finished job.
const outcome = (job, savedAs) => ({
  jobId: job.id,
  status: job.status,
  ...(job.result
    ? { name: job.result.name, inputBytes: job.result.details.inputBytes, outputBytes: job.result.size, details: job.result.details }
    : {}),
  ...(savedAs ? { savedAs } : {}),
  ...(job.error ? { error: job.error } : {}),
})

async function sourcesOf(files, kind) {
  const sources = []
  for (const { root, path } of files) {
    const clean = cleanPath(path)
    if (kindOf(clean) !== kind) throw bad(`${clean} is not ${kind === 'image' ? 'a picture' : kind === 'pdf' ? 'a PDF' : 'a video'}`)
    try {
      sources.push(await app.sourceFromRoot(root, clean))
    } catch (error) {
      throw Object.assign(new Error(`${root}/${clean}: ${error.code === 'ENOENT' ? 'file not found' : error.message}`), { code: error.code === 'ENOENT' ? 'not_found' : 'failed' })
    }
  }
  return sources
}

/**
 * Run the jobs for a tool, show them in the window, wait for them and (by default) save the results to Downloads.
 * call.progress takes the share done as a fraction from 0 to 1.
 */
async function run(tool, kind, files, settings, { save = true } = {}, call) {
  const sources = await sourcesOf(files, kind)
  app.setTool(tool)
  call.progress(0, 'sending the files')
  const jobs = await app.submit(tool, sources, settings, (index, fraction) => call.progress(((index + fraction) / sources.length) * 0.1, `sending file ${index + 1} of ${sources.length}`))
  return { jobs, results: await settle(jobs, save, call) }
}

/** Wait for jobs to finish, then (when asked) save the finished ones into Downloads. Returns one outcome per job. */
async function settle(jobs, save, call) {
  const finished = await app.waitForJobs(
    jobs.map((job) => job.id),
    { signal: call.signal, onProgress: (percent, text) => call.progress(0.1 + (percent / 100) * 0.85, text) },
  )
  const results = []
  for (const job of finished) {
    let savedAs
    if (save && job.status === 'done') {
      try {
        savedAs = await saveToDownloads(job)
      } catch (error) {
        job.error = `finished, but saving to Downloads failed: ${error.message}`
      }
    }
    results.push(outcome(job, savedAs))
  }
  call.progress(1, 'done')
  return results
}

export function registerActions() {
  const settingsFor = (args, keys) => Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]))
  const IMAGE_KEYS = ['format', 'quality', 'targetSizeKb', 'maxWidth']
  // The settings each one-file tool reads from an action's arguments.
  const KEYS = {
    'compress-image': IMAGE_KEYS,
    'convert-video': ['format', 'quality'],
    'trim-video': ['start', 'end', 'format', 'quality'],
    'video-to-gif': ['start', 'duration', 'width', 'fps'],
    'extract-audio': ['format', 'quality'],
    'split-pdf': ['ranges'],
    'number-pdf': ['position', 'start', 'withTotal'],
    'images-to-pdf': ['pageSize'],
  }
  const single = (tool) => async (args, call) => {
    const { jobs, results } = await run(tool, TOOL_KIND[tool], [args], settingsFor(args, KEYS[tool]), { save: args.saveToDownloads !== false }, call)
    return finishOne(jobs[0], results[0])
  }

  const handlers = {
    get_status: async () => {
      const list = app.getJobs()
      const count = (status) => list.filter((job) => job.status === status).length
      return {
        tool: app.getTool(),
        staged: app.stagedFiles(),
        jobs: { queued: count('queued'), running: count('running'), done: count('done'), failed: count('failed'), cancelled: count('cancelled') },
        connected: app.connected(),
      }
    },
    list_files: async ({ root, path }) => {
      const clean = cleanPath(path ?? '')
      if (root === 'samples') {
        const response = await fetch('/api/samples')
        if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'failed' })
        const { samples } = await response.json()
        return { root, path: '', truncated: false, entries: samples.map(({ name, size, kind }) => ({ name, isFolder: false, size, kind })) }
      }
      const listing = await fs.list(root, clean || '.')
      return {
        root,
        path: clean,
        truncated: Boolean(listing.truncated),
        entries: listing.entries.map((entry) => ({
          name: entry.name,
          isFolder: entry.kind === 'directory',
          size: entry.size ?? 0,
          ...(entry.kind === 'file' ? { kind: kindOf(entry.name) } : {}),
        })),
      }
    },
    compress_image: async (args, call) => {
      const { jobs, results } = await run('compress-image', 'image', [args], settingsFor(args, IMAGE_KEYS), { save: args.saveToDownloads !== false }, call)
      return finishOne(jobs[0], results[0])
    },
    convert_video: async (args, call) => {
      const { jobs, results } = await run('convert-video', 'video', [args], settingsFor(args, ['format', 'quality']), { save: args.saveToDownloads !== false }, call)
      return finishOne(jobs[0], results[0])
    },
    merge_pdfs: async (args, call) => {
      const { jobs, results } = await run('merge-pdf', 'pdf', args.files, {}, { save: args.saveToDownloads !== false }, call)
      return finishOne(jobs[0], results[0])
    },
    trim_video: single('trim-video'),
    video_to_gif: single('video-to-gif'),
    extract_audio: single('extract-audio'),
    split_pdf: single('split-pdf'),
    number_pdf: single('number-pdf'),
    images_to_pdf: async (args, call) => {
      const { jobs, results } = await run('images-to-pdf', 'image', args.files, settingsFor(args, KEYS['images-to-pdf']), { save: args.saveToDownloads !== false }, call)
      return finishOne(jobs[0], results[0])
    },
    convert_batch: async (args, call) => {
      const { jobs, results } = await run(args.tool, TOOL_KIND[args.tool], args.files, settingsFor(args, KEYS[args.tool]), { save: args.saveToDownloads !== false }, call)
      return { batch: jobs[0]?.batch ?? null, jobs: results }
    },
    list_jobs: async ({ status }) => ({ jobs: app.getJobs().filter((job) => !status || job.status === status).map(summary) }),
    get_job: async ({ jobId }) => {
      const job = app.getJobs().find((candidate) => candidate.id === jobId)
      if (!job) throw Object.assign(new Error('no such job'), { code: 'not_found' })
      return { ...outcome(job), progress: app.percent(job), ...(etaSeconds(job) != null ? { etaSeconds: Math.round(etaSeconds(job)) } : {}) }
    },
    save_result: async ({ jobId }) => {
      const job = app.getJobs().find((candidate) => candidate.id === jobId)
      if (!job) throw Object.assign(new Error('no such job'), { code: 'not_found' })
      if (job.status !== 'done') throw Object.assign(new Error(`this job is ${job.status}, there is no result to save`), { code: 'bad_state' })
      return { savedAs: await app.save(job, 'downloads') }
    },
    retry_job: async ({ jobId, saveToDownloads: save }, call) => {
      const job = app.getJobs().find((candidate) => candidate.id === jobId)
      if (!job) throw Object.assign(new Error('no such job'), { code: 'not_found' })
      if (job.status !== 'failed' && job.status !== 'cancelled') throw Object.assign(new Error(`this job is ${job.status}; only a failed or cancelled job can be retried`), { code: 'bad_state' })
      app.setTool(job.tool)
      const again = await app.retry(jobId)
      const [result] = await settle([again], save !== false, call)
      return finishOne(again, result)
    },
    cancel_job: async ({ jobId }) => {
      const job = app.getJobs().find((candidate) => candidate.id === jobId)
      if (!job) throw Object.assign(new Error('no such job'), { code: 'not_found' })
      if (job.status !== 'queued' && job.status !== 'running') return { cancelled: false }
      await cancelOrRemove(jobId)
      return { cancelled: true }
    },
    remove_job: async ({ jobId }) => {
      const job = app.getJobs().find((candidate) => candidate.id === jobId)
      if (!job) throw Object.assign(new Error('no such job'), { code: 'not_found' })
      if (job.status === 'queued' || job.status === 'running') throw Object.assign(new Error('this job is still going; cancel it first'), { code: 'bad_state' })
      await cancelOrRemove(jobId)
      return { removed: true }
    },
    clear_finished: async () => ({ removed: await app.clearFinishedNow() }),
  }

  // A conversion that did not finish is an error for the assistant, with the job's own reason.
  function finishOne(job, result) {
    if (result.status === 'done') return result
    throw Object.assign(new Error(result.error ?? `the job ${result.status}`), { code: result.status === 'cancelled' ? 'cancelled' : 'failed' })
  }

  import('acde:actions')
    .then(({ actions }) => {
      for (const def of ACTIONS) {
        actions.handle(def.name, async (args, call) => {
          args = coerce(def.inputSchema, args ?? {})
          const problem = validate(def.inputSchema, args)
          if (problem) return failure('bad_args', problem)
          try {
            return { ok: true, output: await handlers[def.name](args, call) }
          } catch (error) {
            return describe(error)
          }
        })
      }
    })
    .catch(() => {})

  // For development: the same handlers can be tried from the console or `acdev eval` (window.__snap.run(name, args)).
  window.__snap = { run: (name, args = {}) => handlers[name](coerce(ACTIONS.find((x) => x.name === name).inputSchema, args), { signal: new AbortController().signal, progress() {} }), actions: ACTIONS.map((x) => x.name) }
}
