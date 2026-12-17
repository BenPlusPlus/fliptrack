import './load-dev-env.ts'

import { serve } from 'remix/node-fetch-server'

import { assetServer } from './app/assets.ts'
import { migrateAppDatabase } from './app/data/db.ts'
import { createApp } from './app/router.ts'

const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 44100
const hmrProxyPort = process.env.HMR_PROXY_PORT
  ? Number.parseInt(process.env.HMR_PROXY_PORT, 10)
  : null

function requiredEnv(name: string): string {
  let value = process.env[name]
  if (!value) {
    throw new Error(`${name} is required`)
  }
  return value
}

const { router, db } = createApp({
  databaseUrl: requiredEnv('DATABASE_URL'),
  sessionSecret: requiredEnv('SESSION_SECRET'),
  setupSecret: process.env.SETUP_SECRET,
  secureCookies: process.env.NODE_ENV === 'production',
})

await migrateAppDatabase(db)

// Railway (and the HMR proxy) terminate TLS in front of Node. CSRF compares
// Origin to request.url, so trust X-Forwarded-* the same way createAppRequestListener does.
const server = await serve({
  port,
  trustProxy: true,
  async fetch(request) {
    try {
      return await router.fetch(request)
    } catch (error) {
      if (!(request.signal.aborted && error === request.signal.reason)) {
        console.error(error)
      }
      return new Response('Internal Server Error', { status: 500 })
    }
  },
})

if (process.env.REMIX_NODE_HMR) {
  let nodeHmr = await import('remix/node-hmr/runtime')
  nodeHmr.emitServerReady()
}

console.log(`Server listening on http://localhost:${hmrProxyPort ?? server.port}`)

let shuttingDown = false

async function shutdown() {
  if (shuttingDown) {
    await server.stop(true)
    return
  }

  shuttingDown = true

  // Local dev leaves NODE_ENV unset. Drain only in production so Ctrl+C stays immediate.
  if (process.env.NODE_ENV === 'production') {
    let timeout = setTimeout(() => {
      console.warn('Closing remaining server connections after 30 seconds')
      void server.stop(true)
    }, 30_000)
    timeout.unref()

    await server.stop()
    clearTimeout(timeout)
  } else {
    await server.stop(true)
  }

  try {
    await db.close()
    await assetServer.close()
  } catch (error) {
    console.error(error)
    process.exit(1)
  }

  process.exit(0)
}

process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})
