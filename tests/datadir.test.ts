import { describe, expect, test } from 'bun:test'
import { chooseDataDir, fsTypeOf, isMemoryBacked } from '../server/datadir'

// /proc/self/mountinfo of the app's sandbox on the Dopame OS guest: /home/tester is a tmpfs, a few folders are bound from the disk.
const SANDBOX = [
  '802 801 254:2 / / rw,relatime - acfs /dev/vda2 rw',
  '818 802 0:80 / /home/tester rw,nosuid,nodev,relatime - tmpfs tmpfs rw,mode=755,uid=1001,gid=1001',
  '825 818 254:2 /home/tester/Downloads /home/tester/Downloads rw,nosuid - acfs /dev/vda2 rw',
  '833 818 254:2 /home/tester/.local/share/acde/storage/app-x /home/tester/.local/share/acde/storage/app-x rw - acfs /dev/vda2 rw',
  '834 818 254:2 /home/tester/.local/share/acde/files/snapotter /home/tester/.local/share/acde/files/snapotter rw - acfs /dev/vda2 rw',
  '840 818 0:81 / /home/tester/My\\040Folder rw - ext4 /dev/vdb rw',
].join('\n')

describe('fsTypeOf', () => {
  test('the innermost mount wins', () => {
    expect(fsTypeOf('/home/tester/.local/share/acde/apps/snapotter', SANDBOX)).toBe('tmpfs')
    expect(fsTypeOf('/home/tester/.local/share/acde/files/snapotter', SANDBOX)).toBe('acfs')
    expect(fsTypeOf('/home/tester/.local/share/acde/files/snapotter/uploads', SANDBOX)).toBe('acfs')
    expect(fsTypeOf('/home/tester/Downloads/x', SANDBOX)).toBe('acfs')
    expect(fsTypeOf('/etc/hosts', SANDBOX)).toBe('acfs')
  })
  test('a name that only starts like a mount is not inside it, and escaped spaces are read', () => {
    expect(fsTypeOf('/home/testerx/a', SANDBOX)).toBe('acfs')
    expect(fsTypeOf('/home/tester/My Folder/a', SANDBOX)).toBe('ext4')
  })
  test('no mount table, no answer', () => {
    expect(fsTypeOf('/a', '')).toBeNull()
    expect(isMemoryBacked('/a', '')).toBe(false)
  })
})

describe('chooseDataDir', () => {
  const env = { ACDE_APP_DATA: '/home/tester/.local/share/acde/apps/snapotter', ACDE_APP_ID: 'snapotter', HOME: '/home/tester' }
  test('a data folder on a real disk is used as it is', () => {
    const answer = chooseDataDir({ ...env, ACDE_APP_DATA: '/home/tester/Downloads/data' }, SANDBOX, () => true)
    expect(answer).toEqual({ dir: '/home/tester/Downloads/data', reason: 'ACDE_APP_DATA' })
  })
  test('a data folder in memory gives way to the private folder', () => {
    const made: string[] = []
    const answer = chooseDataDir(env, SANDBOX, (path) => (made.push(path), true))
    expect(answer.dir).toBe('/home/tester/.local/share/acde/files/snapotter')
    expect(made).toEqual(['/home/tester/.local/share/acde/files/snapotter'])
    expect(answer.reason).toContain('private folder')
  })
  test('XDG_DATA_HOME moves the private folder', () => {
    const answer = chooseDataDir({ ...env, XDG_DATA_HOME: '/home/tester/.local/share' }, SANDBOX, () => true)
    expect(answer.dir).toBe('/home/tester/.local/share/acde/files/snapotter')
  })
  test('when nothing better exists the configured folder stays, with a warning in the reason', () => {
    expect(chooseDataDir(env, SANDBOX, () => false).reason).toContain('will not survive')
    expect(chooseDataDir({ ...env, HOME: undefined }, SANDBOX, () => true).dir).toBe(env.ACDE_APP_DATA)
  })
})
