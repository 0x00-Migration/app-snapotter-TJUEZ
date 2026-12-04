import { describe, expect, test } from 'bun:test'
import { batchEtaSeconds, etaSeconds, roughDuration } from '../src/eta.js'

const job = (over: Record<string, unknown>) => ({ status: 'running', progress: 0.5, startedAt: 0, ...over })

describe('etaSeconds', () => {
  test('half done after 20 s means 20 s left', () => {
    expect(etaSeconds(job({}), 20_000)).toBeCloseTo(20)
  })
  test('a quarter done after 10 s means 30 s left', () => {
    expect(etaSeconds(job({ progress: 0.25 }), 10_000)).toBeCloseTo(30)
  })
  test('no estimate too early, without progress, or when not running', () => {
    expect(etaSeconds(job({ progress: 0.01 }), 20_000)).toBeNull()
    expect(etaSeconds(job({ progress: null }), 20_000)).toBeNull()
    expect(etaSeconds(job({ status: 'queued' }), 20_000)).toBeNull()
    expect(etaSeconds(job({ status: 'done', progress: 1 }), 20_000)).toBeNull()
    expect(etaSeconds(job({ startedAt: undefined }), 20_000)).toBeNull()
    expect(etaSeconds(job({}), 500)).toBeNull()
  })
})

describe('batchEtaSeconds', () => {
  test('running job plus waiting jobs at the pace of the finished ones', () => {
    const jobs = [
      job({ status: 'done', progress: 1, startedAt: 0, finishedAt: 30_000 }),
      job({ progress: 0.5, startedAt: 30_000 }),
      job({ status: 'queued', progress: 0 }),
      job({ status: 'queued', progress: 0 }),
    ]
    // running: 10 s elapsed at 50 % -> 10 s left; two waiting at 30 s each
    expect(batchEtaSeconds(jobs, 40_000)).toBeCloseTo(70)
  })
  test('nothing to go by yet gives null; a finished batch gives null', () => {
    expect(batchEtaSeconds([job({ status: 'queued', progress: 0 })], 1000)).toBeNull()
    expect(batchEtaSeconds([job({ status: 'done', progress: 1, finishedAt: 5000 })], 6000)).toBeNull()
  })
  test('with the first job running, its projected total stands in for the others', () => {
    const jobs = [job({ progress: 0.5, startedAt: 0 }), job({ status: 'queued', progress: 0 })]
    // first: 20 s elapsed, 20 s left, total 40 s; the waiting one counts 40 s
    expect(batchEtaSeconds(jobs, 20_000)).toBeCloseTo(60)
  })
})

describe('roughDuration', () => {
  test('rounds up to something readable', () => {
    expect(roughDuration(3)).toEqual({ unit: 's', value: 5 })
    expect(roughDuration(42)).toEqual({ unit: 's', value: 45 })
    expect(roughDuration(100)).toEqual({ unit: 'min', value: 2 })
    expect(roughDuration(61 * 60)).toEqual({ unit: 'min', value: 61 })
    expect(roughDuration(3 * 3600 + 5)).toEqual({ unit: 'h', value: 4 })
  })
})
