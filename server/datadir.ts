// Where the backend keeps its files (uploads, results, state.json).
//
// The documented place is ACDE_APP_DATA ($XDG_DATA_HOME/acde/apps/<id>), and `acdev dev` keeps it. On the Dopame OS
// guest tested here the app's sandbox has a memory-backed /home/<user> (a tmpfs) and binds only a few folders from the
// real disk, and apps/<id> is not one of them: everything written there was gone when the app was closed. The app's
// private folder ($XDG_DATA_HOME/acde/files/<id>) is bound from the disk, so it is the fallback.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

const MEMORY_BACKED = new Set(['tmpfs', 'ramfs'])

/** The file system type of the mount a path lives on, from the text of /proc/self/mountinfo; null when it is not listed. */
export function fsTypeOf(path: string, mountinfo: string): string | null {
  const target = resolve(path)
  let best: { mount: string; type: string } | null = null
  for (const line of mountinfo.split('\n')) {
    const dash = line.indexOf(' - ')
    if (dash < 0) continue
    const fields = line.slice(0, dash).split(' ')
    const mount = (fields[4] ?? '').replace(/\\(\d{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))
    const type = line.slice(dash + 3).split(' ')[0]
    if (!mount || !type) continue
    const inside = mount === sep || target === mount || target.startsWith(mount.endsWith(sep) ? mount : mount + sep)
    if (inside && (!best || mount.length >= best.mount.length)) best = { mount, type }
  }
  return best?.type ?? null
}

export const isMemoryBacked = (path: string, mountinfo: string) => MEMORY_BACKED.has(fsTypeOf(path, mountinfo) ?? '')

/** The folder to use: ACDE_APP_DATA unless it lives in memory, then the app's private folder; `reason` says why. */
export function chooseDataDir(
  env: Record<string, string | undefined> = process.env,
  mountinfo = existsSync('/proc/self/mountinfo') ? readFileSync('/proc/self/mountinfo', 'utf8') : '',
  mkdir: (path: string) => boolean = (path) => {
    try {
      mkdirSync(path, { recursive: true })
      return true
    } catch {
      return false
    }
  },
): { dir: string; reason: string } {
  const configured = env.ACDE_APP_DATA || process.cwd()
  if (!isMemoryBacked(configured, mountinfo)) return { dir: configured, reason: 'ACDE_APP_DATA' }
  const home = env.HOME
  const id = env.ACDE_APP_ID || 'snapotter'
  if (home) {
    const base = env.XDG_DATA_HOME || join(home, '.local/share')
    const privateDir = join(base, 'acde/files', id)
    if (mkdir(privateDir) && !isMemoryBacked(privateDir, mountinfo)) return { dir: privateDir, reason: 'the private folder (ACDE_APP_DATA is kept in memory here)' }
  }
  return { dir: configured, reason: 'ACDE_APP_DATA, which is memory-backed: data will not survive closing the app' }
}
