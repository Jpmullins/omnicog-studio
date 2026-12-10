#!/usr/bin/env node
import { runWorker } from './worker-cli.js'

try {
  await runWorker(process.argv.slice(2), 'merocosm-worker')
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
