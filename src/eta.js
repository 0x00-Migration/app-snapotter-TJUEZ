// How long a job still needs, from how far it has come. Pure functions (no DOM), so they are unit-tested.

/** Seconds left for a running job, or null when it is too early to say (under 3 %) or there is no progress to go by. */
export function etaSeconds(job, now = Date.now()) {
  if (job.status !== 'running' || job.progress == null || job.startedAt == null) return null
  if (job.progress < 0.03 || job.progress >= 1) return null
  const elapsed = (now - job.startedAt) / 1000
  if (elapsed < 1) return null
  return Math.max(0, (elapsed * (1 - job.progress)) / job.progress)
}

/**
 * Seconds left for a batch: what the running jobs still need, plus the waiting jobs at the typical time a job of this
 * batch takes (the mean of the finished ones, or of the running ones' projected totals). Null when nothing to go by.
 */
export function batchEtaSeconds(jobs, now = Date.now()) {
  const waiting = jobs.filter((job) => job.status === 'queued').length
  const running = jobs.filter((job) => job.status === 'running')
  const durations = jobs.filter((job) => job.status === 'done' && job.startedAt != null && job.finishedAt != null).map((job) => (job.finishedAt - job.startedAt) / 1000)
  if (durations.length === 0) {
    for (const job of running) {
      const eta = etaSeconds(job, now)
      if (eta != null) durations.push((now - job.startedAt) / 1000 + eta)
    }
  }
  if (waiting === 0 && running.length === 0) return null
  const typical = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null
  let total = 0
  for (const job of running) {
    const eta = etaSeconds(job, now)
    if (eta == null) {
      if (typical == null) return null
      total += typical
    } else total += eta
  }
  if (waiting > 0) {
    if (typical == null) return null
    total += waiting * typical
  }
  return total
}

/** 45 -> {unit:'s', value:45}; 130 -> {unit:'min', value:3}; 7300 -> {unit:'h', value:2}. Rounded up so it never promises too much. */
export function roughDuration(seconds) {
  if (seconds < 90) return { unit: 's', value: Math.max(1, Math.ceil(seconds / 5) * 5) }
  if (seconds < 90 * 60) return { unit: 'min', value: Math.ceil(seconds / 60) }
  return { unit: 'h', value: Math.ceil(seconds / 3600) }
}
