import { createHash } from 'node:crypto'
import { Transform } from 'node:stream'
import type { CodingInference } from '../shared/coding.js'

type Protocol = 'messages' | 'responses' | 'completions' | 'gemini'
type ParsedUsage = { input?: number; output?: number; cached?: number; created?: number; reasoning?: number }
const frameLimit = 4 * 1024 * 1024
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const tokens = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000_000
  ? value : undefined

/** Lossless relay usage capture, adapted from Antigravity’s streaming meter. */
export function createRelayMeter(options: {
  protocol: Protocol; contentType: string; model: string; requestHash: string; started: number; record: (inference: CodingInference) => void
}): Transform {
  const sse = /^text\/event-stream\b/i.test(options.contentType)
  const decoder = new TextDecoder()
  const responseHash = createHash('sha256')
  const usage: ParsedUsage = {}
  let providerRequestId: string | undefined
  let buffer = ''
  let event: string[] = []
  let eventSize = 0
  let discardEvent = false
  let discardLine = false
  let emitted = false

  function readJson(text: string) {
    let data
    try { data = object(JSON.parse(text)) } catch { return }
    if (!data) return
    const message = object(data.message)
    const completion = object(data.response) ?? data
    const providerId = completion.id ?? message?.id ?? data.responseId
    if (!providerRequestId && typeof providerId === 'string' && providerId.length <= 256) providerRequestId = providerId
    const protocol = options.protocol
    const units = object(protocol === 'gemini' ? data.usageMetadata : completion.usage ?? message?.usage)
    if (!units) return
    const raw: ParsedUsage = protocol === 'messages' ? {
      input: tokens(units.input_tokens), output: tokens(units.output_tokens), cached: tokens(units.cache_read_input_tokens),
      created: tokens(units.cache_creation_input_tokens),
    } : protocol === 'gemini' ? {
      input: tokens(units.promptTokenCount), output: tokens(units.candidatesTokenCount), cached: tokens(units.cachedContentTokenCount),
      reasoning: tokens(units.thoughtsTokenCount),
    } : {
      input: tokens(units.input_tokens ?? units.prompt_tokens), output: tokens(units.output_tokens ?? units.completion_tokens),
      cached: tokens(object(units.input_tokens_details ?? units.prompt_tokens_details)?.cached_tokens),
      reasoning: tokens(object(units.output_tokens_details ?? units.completion_tokens_details)?.reasoning_tokens),
    }
    for (const name of Object.keys(raw) as (keyof ParsedUsage)[]) {
      const value = raw[name]
      if (value !== undefined) usage[name] = usage[name] === undefined ? value : Math.max(usage[name], value)
    }
  }

  function finishEvent() {
    if (event.length && !discardEvent) readJson(event.join('\n'))
    event = []
    eventSize = 0
    discardEvent = false
  }

  function readLine(line: string) {
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (!line.length) {
      finishEvent()
    } else if (line.startsWith('data:') && !discardEvent) {
      const value = line.slice(5).replace(/^ /, '')
      eventSize += value.length + 1
      if (eventSize > frameLimit) {
        discardEvent = true
        event = []
      } else event.push(value)
    }
  }

  function consume(text: string) {
    if (!sse) {
      if (!discardEvent && buffer.length + text.length <= frameLimit) buffer += text
      else { buffer = ''; discardEvent = true }
      return
    }
    for (const [index, line] of text.split('\n').entries()) {
      if (index > 0) {
        if (!discardLine) readLine(buffer)
        discardLine = false
        buffer = ''
      }
      if (discardLine) continue
      if (buffer.length + line.length > frameLimit) {
        buffer = ''
        discardLine = true
        discardEvent = true
      } else buffer += line
    }
  }

  function publish(streamComplete: boolean) {
    if (emitted) return
    emitted = true
    const inputTokens = (usage.input ?? 0) + (options.protocol === 'messages' ? (usage.cached ?? 0) + (usage.created ?? 0) : 0)
    const outputTokens = (usage.output ?? 0) + (options.protocol === 'gemini' ? usage.reasoning ?? 0 : 0)
    try {
      options.record({ model: options.model, requestHash: options.requestHash, providerRequestId,
        responseHash: responseHash.digest('hex'), elapsedMs: Math.round(performance.now() - options.started), streamComplete,
        usage: usage.input === undefined || usage.output === undefined ? undefined : {
          inputTokens, outputTokens, cachedTokens: usage.cached, reasoningTokens: usage.reasoning,
        } })
    } catch {
      // Telemetry cannot change the bytes or error delivered to the caller.
    }
  }

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      responseHash.update(chunk)
      consume(decoder.decode(chunk, { stream: true }))
      callback(null, chunk)
    },
    flush(callback) {
      consume(decoder.decode())
      if (sse) {
        if (buffer && !discardLine) readLine(buffer)
        finishEvent()
      } else if (!discardEvent) readJson(buffer)
      publish(true)
      callback()
    },
    destroy(error, callback) {
      publish(false)
      callback(error)
    },
  })
}
