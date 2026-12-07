import { parentPort, workerData } from 'node:worker_threads'
import { inspectAdaptiveCharter } from './adaptive-review.js'
parentPort!.postMessage(inspectAdaptiveCharter(workerData))
