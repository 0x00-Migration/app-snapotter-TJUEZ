import { describe, expect, test } from 'bun:test'
import {
  formatBytes, kindOf, outputName, parseDuration, parseProgressLine, parseVideoSize, safeName, videoArgs,
} from '../server/formats'
import { imageSettings, videoSettings } from '../server/settings'

describe('names and kinds', () => {
  test('kindOf sorts files by extension', () => {
    expect(kindOf('Photo.JPG')).toBe('image')
    expect(kindOf('a.pdf')).toBe('pdf')
    expect(kindOf('clip.MKV')).toBe('video')
    expect(kindOf('notes.txt')).toBe('other')
    expect(kindOf('noextension')).toBe('other')
  })

  test('safeName strips folders and control characters', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd')
    expect(safeName('a\\b\\c.png')).toBe('c.png')
    expect(safeName('bad:na?me.png')).toBe('bad_na_me.png')
    expect(safeName('...')).toBe('file')
    expect(safeName('')).toBe('file')
  })

  test('outputName swaps the extension and avoids a taken name', () => {
    expect(outputName('photo.png', 'webp')).toBe('photo.webp')
    expect(outputName('photo.png', 'jpeg')).toBe('photo.jpg')
    expect(outputName('photo.png', 'webp', new Set(['photo.webp']))).toBe('photo (2).webp')
    expect(outputName('photo.png', 'webp', new Set(['photo.webp', 'photo (2).webp']))).toBe('photo (3).webp')
    expect(outputName('archive.tar.gz', 'mp4')).toBe('archive.tar.mp4')
  })

  test('formatBytes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
  })
})

describe('ffmpeg helpers', () => {
  const banner = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'in.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1280x720 [SAR 1:1 DAR 16:9], 1100 kb/s, 30 fps
  Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, stereo, fltp, 96 kb/s`

  test('parseDuration reads the banner', () => {
    expect(parseDuration(banner)).toBeCloseTo(62.5)
    expect(parseDuration('no duration here')).toBeNull()
    expect(parseDuration('Duration: N/A')).toBeNull()
  })

  test('parseVideoSize reads the video stream, not the audio one', () => {
    expect(parseVideoSize(banner)).toEqual({ width: 1280, height: 720 })
    expect(parseVideoSize('Audio: mp3, 44100 Hz')).toBeNull()
  })

  test('parseProgressLine reads out_time lines', () => {
    expect(parseProgressLine('out_time_us=2500000')).toBeCloseTo(2.5)
    expect(parseProgressLine('out_time_ms=1000000')).toBeCloseTo(1)
    expect(parseProgressLine('frame=12')).toBeNull()
    expect(parseProgressLine('out_time_us=N/A')).toBeNull()
  })

  test('video arguments follow the upstream presets', () => {
    const mp4 = videoArgs('mp4', 'balanced')
    expect(mp4).toContain('libx264')
    expect(mp4[mp4.indexOf('-crf') + 1]).toBe('23')
    expect(mp4).toContain('+faststart')
    expect(videoArgs('mkv', 'high')[videoArgs('mkv', 'high').indexOf('-crf') + 1]).toBe('18')
    expect(videoArgs('mov', 'small')[videoArgs('mov', 'small').indexOf('-crf') + 1]).toBe('28')
    const webm = videoArgs('webm', 'balanced')
    expect(webm).toContain('libvpx-vp9')
    expect(webm).toContain('libopus')
    expect(webm[webm.indexOf('-crf') + 1]).toBe('32')
    expect(videoArgs('webm', 'small')[videoArgs('webm', 'small').indexOf('-crf') + 1]).toBe('40')
    expect(videoArgs('avi', 'balanced')).toContain('libmp3lame')
  })

  test('encoders are kept to two threads (the app has a 1 GiB memory limit)', () => {
    for (const format of ['mp4', 'webm', 'mkv', 'avi', 'mov'] as const) {
      const args = videoArgs(format, 'balanced')
      expect(args[args.indexOf('-threads') + 1]).toBe('2')
    }
  })
})

describe('settings', () => {
  test('image defaults and text numbers', () => {
    expect(imageSettings({})).toEqual({ format: 'same', mode: 'quality', quality: 80, targetSizeKb: undefined, maxWidth: undefined })
    expect(imageSettings({ format: 'JPG', quality: '65' }).format).toBe('jpeg')
    expect(imageSettings({ format: 'webp', quality: ' 65 ' }).quality).toBe(65)
    expect(imageSettings({ targetSizeKb: '120' })).toMatchObject({ mode: 'targetSize', targetSizeKb: 120 })
  })

  test('bad image settings are refused with a reason', () => {
    expect(() => imageSettings({ format: 'bmp' })).toThrow('format must be one of')
    expect(() => imageSettings({ quality: 0 })).toThrow('between 1 and 100')
    expect(() => imageSettings({ quality: 'high' })).toThrow('quality must be a number')
    expect(() => imageSettings({ mode: 'targetSize' })).toThrow('targetSizeKb is required')
    expect(() => imageSettings({ targetSizeKb: -3 })).toThrow('above 0')
  })

  test('video settings', () => {
    expect(videoSettings({})).toEqual({ format: 'mp4', quality: 'balanced' })
    expect(videoSettings({ format: 'WEBM', quality: 'small' })).toEqual({ format: 'webm', quality: 'small' })
    expect(() => videoSettings({ format: 'flv' })).toThrow('format must be one of')
    expect(() => videoSettings({ quality: 'ultra' })).toThrow('quality must be one of')
  })
})
