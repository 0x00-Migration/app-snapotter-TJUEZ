// SnapOtter backend: receives uploads, queues the conversion jobs and returns the results.
// The routes are in server/app.ts (the list of endpoints is at the top of that file).
import { join } from 'node:path'
import { createApp } from './server/app'
import { chooseDataDir } from './server/datadir'
import { Store } from './server/queue'

const chosen = process.env.ACDE_APP_DATA ? chooseDataDir() : { dir: join(process.cwd(), '.snapotter-data'), reason: 'a folder next to the program (no ACDE_APP_DATA)' }
const dataDir = chosen.dir
console.log(`snapotter: data in ${dataDir} (${chosen.reason})`)
const store = new Store(dataDir)
await store.load()

export default {
  fetch: createApp(store),
  // Jobs run for minutes and the event stream stays open; do not let the server cut idle connections.
  idleTimeout: 0,
}
