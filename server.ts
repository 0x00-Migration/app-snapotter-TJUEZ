// SnapOtter backend: receives uploads, queues the conversion jobs and returns the results.
// The routes are in server/app.ts (the list of endpoints is at the top of that file).
import { join } from 'node:path'
import { createApp } from './server/app'
import { Store } from './server/queue'

const dataDir = process.env.ACDE_APP_DATA ?? join(process.cwd(), '.snapotter-data')
const store = new Store(dataDir)
await store.load()

export default {
  fetch: createApp(store),
  // Jobs run for minutes and the event stream stays open; do not let the server cut idle connections.
  idleTimeout: 0,
}
