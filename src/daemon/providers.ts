import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { InferenceFailure, RouteUnavailable } from '../kernel/events.js'
import { providerSchema } from '../shared/protocol.js'
import type { Discovery, Provider, ProviderModel, ProviderRoute } from '../shared/protocol.js'

const origins = {
  openai: 'https://api.openai.com/v1',
  'openai-plan': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

type ProviderEndpoint = Pick<Provider, 'kind' | 'baseUrl'>

export function providerUrl(provider: ProviderEndpoint): string {
  if (provider.kind !== 'compatible') return origins[provider.kind]
  const url = new URL(provider.baseUrl)
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Enter an endpoint URL without credentials, a query, or a fragment.')
  }
  return url.href.replace(/\/+$/, '')
}

export function validateKey(provider: ProviderEndpoint, key?: string): void {
  if (!key) return
  const url = new URL(providerUrl(provider))
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Use HTTPS or an SSH-forwarded loopback endpoint when sending an API key.')
  }
}

function modelHeaders(kind: Provider['kind'], key?: string): Record<string, string> {
  if (kind === 'anthropic') return { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' }
  if (kind === 'gemini') return { 'x-goog-api-key': key ?? '' }
  return key ? { authorization: 'Bearer ' + key } : {}
}

class ProviderStatusError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
class InvalidProviderResponse extends Error {}

const outageStatuses = new Set([429, 500, 502, 503, 504, 529])
const connectionFailures = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_SOCKET'])
export function meteredRouteUnavailable(error: unknown): RouteUnavailable | undefined {
  if (error instanceof ProviderStatusError && outageStatuses.has(error.status)) return 'provider-status'
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout'
  if (!(error instanceof TypeError) || !error.cause || typeof error.cause !== 'object' || !('code' in error.cause)) return undefined
  const { code } = error.cause
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'timeout'
  if (typeof code === 'string' && connectionFailures.has(code)) return 'connection'
}

export function meteredFailure(error: unknown): InferenceFailure {
  if (error instanceof ProviderStatusError) {
    if (error.status >= 300 && error.status <= 599) return { kind: 'provider-http', status: error.status }
    return { kind: 'invalid-provider-response' }
  }
  const unavailable = meteredRouteUnavailable(error)
  if (unavailable === 'connection' || unavailable === 'timeout') return { kind: unavailable }
  if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof InvalidProviderResponse) {
    return { kind: 'invalid-provider-response' }
  }
  return { kind: 'execution-error' }
}

async function request(url: string, signal: AbortSignal, options: RequestInit = {}, timeoutMs = 120_000): Promise<unknown> {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 429) throw new ProviderStatusError(response.status, 'Provider quota or rate limit reached.')
    if (response.status === 401) throw new ProviderStatusError(401, 'The model server rejected the API key (HTTP 401). Reconnect this model in Connections and paste the complete key, including its prefix.')
    if (response.status === 403) throw new ProviderStatusError(403, 'The model server denied access (HTTP 403). Check that this key is allowed to use the selected model, or choose another model.')
    throw new ProviderStatusError(response.status, 'Provider returned HTTP ' + response.status + '.')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new InvalidProviderResponse('The provider returned an empty response.')
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > 4_000_000) throw new InvalidProviderResponse('The provider response exceeded the size limit.')
      body += decoder.decode(next.value, { stream: true })
    }
    return JSON.parse(body + decoder.decode())
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

const catalogId = providerSchema.shape.model
const catalogLabel = z.string().trim().min(1).max(160)
const modelEntry = z.object({ id: catalogId, display_name: z.unknown().optional(), lifecycle: z.unknown().optional() })
const geminiEntry = z.object({ name: z.string().startsWith('models/').transform(name => name.slice(7)).pipe(catalogId),
  displayName: z.unknown().optional(), supportedGenerationMethods: z.array(z.string()).optional() })
const modelPage = z.object({ data: z.array(z.unknown()), has_more: z.boolean().optional(), last_id: z.string().max(2048).nullish() })
const geminiPage = z.object({ models: z.array(z.unknown()).default([]), nextPageToken: z.string().max(2048).optional() })

export async function listProviderModels(provider: Omit<ProviderRoute, 'ssh'>, key: string, signal: AbortSignal): Promise<ProviderModel[]> {
  validateKey(provider, key)
  if (provider.kind !== 'compatible' && !key) throw new Error('Enter an API key to load models.')
  const url = new URL(providerUrl(provider) + '/models')
  const headers = { accept: 'application/json', ...modelHeaders(provider.kind, key) }
  const models = new Map<string, ProviderModel>()
  const cursors = new Set<string>()
  const gemini = provider.kind === 'gemini'
  const anthropic = provider.kind === 'anthropic'
  if (gemini) url.searchParams.set('pageSize', '100')
  if (anthropic) url.searchParams.set('limit', '100')

  function add(id: string, label?: unknown) {
    if (models.has(id)) return
    if (models.size >= 2500) throw new Error('The model catalog exceeded the lookup limit. Enter a model ID directly.')
    models.set(id, { id, label: catalogLabel.safeParse(label).data })
  }

  for (let page = 0; page < 16; page++) {
    const response = await request(url.href, signal, { headers })
    let cursor: string | undefined | null
    if (gemini) {
      const result = geminiPage.safeParse(response)
      if (!result.success) throw new Error('The provider did not return a recognized model catalog.')
      for (const entry of result.data.models) {
        const model = geminiEntry.safeParse(entry).data
        if (model?.supportedGenerationMethods?.includes('generateContent')) add(model.name, model.displayName)
      }
      cursor = result.data.nextPageToken
    } else {
      const result = modelPage.safeParse(response)
      if (!result.success) throw new Error('The provider did not return a recognized model catalog.')
      for (const entry of result.data.data) {
        const model = modelEntry.safeParse(entry).data
        if (model && model.lifecycle !== 'retired') add(model.id, model.display_name)
      }
      if (anthropic && result.data.has_more) {
        cursor = result.data.last_id
        if (!cursor) throw new Error('The provider returned an incomplete model catalog.')
      }
    }
    if (!cursor) return [...models.values()]
    if (cursors.has(cursor)) throw new Error('The provider repeated a model catalog page.')
    cursors.add(cursor)
    url.searchParams.set(gemini ? 'pageToken' : 'after_id', cursor)
  }
  throw new Error('The model catalog exceeded the lookup limit. Enter a model ID directly.')
}

export async function generate(provider: Provider, key: string | undefined, prompt: string, signal: AbortSignal, timeoutMs?: number, maxOutputTokens?: number): Promise<string> {
  validateKey(provider, key)
  if (provider.kind !== 'compatible' && !key) throw new Error('Reconnect this provider to supply its API key.')
  const headers = { 'content-type': 'application/json', ...modelHeaders(provider.kind, key) }
  const baseUrl = providerUrl(provider)
  if (provider.kind === 'openai-plan' && key) return planResponse(provider.model, key, prompt, signal, undefined, timeoutMs)
  let url = baseUrl + '/chat/completions'
  let body: unknown = {
    model: provider.model,
    messages: [{ role: 'user', content: prompt }],
    ...(maxOutputTokens !== undefined ? provider.kind === 'openai' ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens } : {}),
    ...(provider.kind === 'compatible' && provider.thinking === 'disabled' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
  }
  if (provider.kind === 'anthropic') {
    url = baseUrl + '/messages'
    body = { model: provider.model, max_tokens: maxOutputTokens ?? 4096, messages: [{ role: 'user', content: prompt }] }
  }
  if (provider.kind === 'gemini') {
    url = baseUrl + '/models/' + encodeURIComponent(provider.model.replace(/^models\//, '')) + ':generateContent'
    body = { contents: [{ role: 'user', parts: [{ text: prompt }] }], ...(maxOutputTokens !== undefined ? { generationConfig: { maxOutputTokens } } : {}) }
  }
  const result = await request(url, signal, { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs) as {
    choices?: { message?: { content?: string } }[]
    content?: { text?: string }[]
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]
  }
  const answer = (
    provider.kind === 'anthropic' ? result.content?.map(part => part.text).filter(Boolean).join('\n') :
    provider.kind === 'gemini' ? result.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text).filter(Boolean).join('\n') :
    result.choices?.[0]?.message?.content
  )?.trim()
  if (!answer) throw new Error('The provider returned no text for this task.')
  return answer
}

export async function checkProviderAccess(provider: Provider, key: string): Promise<void> {
  if (provider.kind === 'openai-plan') throw new Error('Use Continue with ChatGPT for a plan connection.')
  try {
    await generate(provider, key, 'Reply with the single word ready.', AbortSignal.timeout(30_000), 30_000, 512)
  } catch (cause) {
    const failure = meteredFailure(cause)
    if (failure.kind === 'provider-http' && failure.status === 404) throw new Error('The server could not answer with this model (HTTP 404). Choose a model served by this endpoint and try again.')
    if (failure.kind === 'timeout') throw new Error('The model did not answer within 30 seconds. If it is still loading, wait for it to finish and try Connect again.')
    if (failure.kind === 'connection') throw new Error('The model server could not be reached. Check that it is running and your connection is available, then try again.')
    if (cause instanceof Error && cause.message === 'The provider returned no text for this task.') throw new Error('The model answered without usable text. For a local reasoning model, try Direct responses in Model options, or choose another model.')
    throw cause
  }
}

type MeteredInput = { system: string; prompt: string; maxOutputTokens: number; temperature?: number;
  choices?: readonly string[]; choiceLogprobs?: true; choiceScorePolicy?: 'conditional'; jsonSchema?: object;
  jsonSchemaFormat?: 'response_format'; samplingSeed?: number }
export const meteredSamplingSeed = z.number().int().min(0).max(2 ** 48 - 1)
export type MeteredCompletion = {
  text: string
  complete: boolean
  finishReason?: string
  requestId?: string
  choiceLogprobs?: number[]
  rawChoiceLogprobs?: number[]
  usage?: { inputTokens: number; outputTokens: number; reasoningTokens?: number; cachedTokens?: number }
}
const meteredCount = z.number().int().min(0).max(100_000_000_000)
const meteredId = z.string().min(1).max(256)
const completionPart = z.object({ text: z.string().optional(), thought: z.boolean().optional() })
const chatMetered = z.object({
  id: meteredId.optional(),
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }), finish_reason: z.string().nullish(), logprobs: z.unknown().optional() })).default([]),
  usage: z.object({ prompt_tokens: meteredCount, completion_tokens: meteredCount,
    completion_tokens_details: z.object({ reasoning_tokens: meteredCount.optional() }).nullish(),
    prompt_tokens_details: z.object({ cached_tokens: meteredCount.optional() }).nullish() }).nullish(),
})
const tokenScore = z.object({ token: z.string(), logprob: z.number().gt(-9_999).max(0) })
const chatLogprobs = z.object({ content: z.array(z.unknown()).min(1).max(32) })
const choiceTokenScore = tokenScore.extend({ top_logprobs: z.array(tokenScore).max(8) })

function readChoiceLogprobs(logprobs: unknown, text: string, choices: readonly string[], policy?: 'conditional') {
  const parsed = chatLogprobs.safeParse(logprobs)
  if (!parsed.success) return undefined
  const firstScore = choiceTokenScore.safeParse(parsed.data.content[0])
  if (!firstScore.success) return undefined
  const first = firstScore.data
  if (first.token !== text || !choices.includes(first.token)) return undefined
  if (policy && first.top_logprobs.length !== choices.length) return undefined
  const alternatives = new Map(first.top_logprobs.map(entry => [entry.token, entry.logprob]))
  if (alternatives.size !== first.top_logprobs.length || alternatives.get(first.token) !== first.logprob) return undefined
  const scores = choices.map(token => alternatives.get(token))
  if (!scores.every(score => score !== undefined)) return undefined
  const mass = scores.reduce((sum, score) => sum + Math.exp(score), 0)
  const highest = Math.max(...scores)
  if (Math.abs(mass - 1) > (policy ? 0.01 : 0.001) || highest - first.logprob > 0.001) return undefined
  if (!policy) return { choiceLogprobs: scores }
  const shifted = scores.map(score => score - highest)
  const normalization = Math.log(shifted.reduce((sum, score) => sum + Math.exp(score), 0))
  return { choiceLogprobs: shifted.map(score => score - normalization), rawChoiceLogprobs: scores }
}
const claudeMetered = z.object({
  id: meteredId.optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]),
  stop_reason: z.string().nullish(),
  usage: z.object({ input_tokens: meteredCount, output_tokens: meteredCount,
    cache_read_input_tokens: meteredCount.nullish(), cache_creation_input_tokens: meteredCount.nullish() }).nullish(),
})
const geminiMetered = z.object({
  responseId: meteredId.optional(),
  candidates: z.array(z.object({ content: z.object({ parts: z.array(completionPart) }).optional(), finishReason: z.string().optional() })).default([]),
  usageMetadata: z.object({ promptTokenCount: meteredCount, candidatesTokenCount: meteredCount.default(0),
    thoughtsTokenCount: meteredCount.optional(), cachedContentTokenCount: meteredCount.optional() }).nullish(),
})

export async function generateMetered(provider: Provider, key: string | undefined, input: MeteredInput,
  signal: AbortSignal, timeoutMs?: number): Promise<MeteredCompletion> {
  if (provider.kind === 'openai-plan') throw new Error('Metered organization runs require an API or local model route.')
  validateKey(provider, key)
  if ((input.choices || input.jsonSchema) && provider.kind !== 'compatible') throw new Error('Constrained output requires a compatible endpoint.')
  if (input.choices && input.jsonSchema) throw new Error('Choose one constrained response format.')
  if (input.choiceLogprobs && (!input.choices || input.temperature !== 0)) throw new Error('Choice scores require constrained greedy decoding.')
  if (input.choiceScorePolicy && (!input.choiceLogprobs || input.choices?.length !== 2)) throw new Error('Conditional scores require two constrained choices.')
  if (input.samplingSeed !== undefined && (!input.choices || (input.temperature ?? 0) <= 0 || !meteredSamplingSeed.safeParse(input.samplingSeed).success)) {
    throw new Error('Use a valid seed with non-greedy constrained sampling.')
  }
  if (provider.kind !== 'compatible' && !key) throw new Error('Configure an API credential for this model route.')
  const baseUrl = providerUrl(provider)
  const headers = { 'content-type': 'application/json', ...modelHeaders(provider.kind, key) }
  const temperature = input.temperature === undefined ? {} : { temperature: input.temperature }
  const send = (suffix: string, body: object) => request(baseUrl + suffix, signal, {
    method: 'POST', headers, body: JSON.stringify(body),
  }, timeoutMs)
  if (provider.kind === 'anthropic') {
    const result = claudeMetered.parse(await send('/messages', {
      model: provider.model, system: input.system, messages: [{ role: 'user', content: input.prompt }],
      max_tokens: input.maxOutputTokens, ...temperature,
    }))
    const usage = result.usage
    return {
      text: result.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n'),
      complete: result.stop_reason === 'end_turn' || result.stop_reason === 'stop_sequence', requestId: result.id,
      usage: usage ? {
        inputTokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens, cachedTokens: usage.cache_read_input_tokens ?? undefined,
      } : undefined,
    }
  }
  if (provider.kind === 'gemini') {
    const model = encodeURIComponent(provider.model.replace(/^models\//, ''))
    const result = geminiMetered.parse(await send('/models/' + model + ':generateContent', {
      systemInstruction: { parts: [{ text: input.system }] },
      contents: [{ role: 'user', parts: [{ text: input.prompt }] }],
      generationConfig: { maxOutputTokens: input.maxOutputTokens, responseMimeType: 'application/json', ...temperature },
    }))
    const candidate = result.candidates[0]
    const usage = result.usageMetadata
    return {
      text: candidate?.content?.parts.filter(part => !part.thought).map(part => part.text ?? '').join('') ?? '',
      complete: candidate?.finishReason === 'STOP', requestId: result.responseId,
      usage: usage ? { inputTokens: usage.promptTokenCount, outputTokens: usage.candidatesTokenCount + (usage.thoughtsTokenCount ?? 0),
        reasoningTokens: usage.thoughtsTokenCount, cachedTokens: usage.cachedContentTokenCount } : undefined,
    }
  }
  const schemaFormat = input.jsonSchema && (input.jsonSchemaFormat === 'response_format'
    ? { response_format: { type: 'json_schema', json_schema: { name: 'merocosm_output', schema: input.jsonSchema, strict: true } } }
    : { structured_outputs: { json: input.jsonSchema } })
  const result = chatMetered.parse(await send('/chat/completions', {
    model: provider.model, messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.prompt }],
    ...(provider.kind === 'openai' ? { max_completion_tokens: input.maxOutputTokens } : { max_tokens: input.maxOutputTokens }),
    ...(provider.kind === 'compatible' && provider.thinking === 'disabled' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...schemaFormat,
    ...(input.choices && { structured_outputs: { choice: input.choices } }),
    ...(input.choiceLogprobs && { logprobs: true, top_logprobs: input.choices!.length }),
    ...(input.samplingSeed !== undefined && { seed: input.samplingSeed, top_p: 1, top_k: -1, min_p: 0,
      repetition_penalty: 1, frequency_penalty: 0, presence_penalty: 0 }),
    ...temperature,
  }))
  const choice = result.choices[0]
  const usage = result.usage
  const text = choice?.message.content ?? ''
  const scores = input.choiceLogprobs ? readChoiceLogprobs(choice?.logprobs, text.trim(), input.choices!, input.choiceScorePolicy) : undefined
  return {
    text, complete: choice?.finish_reason === 'stop' && (!input.choices || input.choices.includes(text.trim()))
      && (!input.choiceLogprobs || scores !== undefined), requestId: result.id,
    finishReason: choice?.finish_reason ?? undefined,
    ...scores,
    usage: usage ? { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens,
      reasoningTokens: usage.completion_tokens_details?.reasoning_tokens, cachedTokens: usage.prompt_tokens_details?.cached_tokens } : undefined,
  }
}

export async function generateResponseObject(provider: Provider, key: string | undefined, prompt: string, schema: object, signal: AbortSignal): Promise<string> {
  validateKey(provider, key)
  const format = { type: 'json_schema', name: 'merocosm_coding_report', schema, strict: true }
  if (provider.kind === 'openai-plan') {
    if (!key) throw new Error('Reconnect this ChatGPT account in Connections.')
    return planResponse(provider.model, key, prompt, signal, format)
  }
  const response = await request(providerUrl(provider) + '/responses', signal, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify({
      model: provider.model, input: prompt, store: false,
      text: { format },
      ...(provider.kind === 'compatible' && provider.thinking === 'disabled' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    }),
  }) as { output?: { content?: { type: string; text?: string }[] }[]; output_text?: string }
  const output = response.output_text ?? response.output?.flatMap(item => item.content ?? [])
    .filter(item => item.type === 'output_text').map(item => item.text ?? '').join('')
  if (!output?.trim()) throw new Error('The provider returned no structured report.')
  return output
}

export class ChatgptPlanError extends Error {
  constructor(message: string, readonly suspend: boolean) { super(message) }
}

function planError(status: number, code: unknown, id: string | null): Error {
  const modes: Record<string, string> = {
    subscription_sharing_user_not_eligible: 'This account or workspace is ineligible for ChatGPT plan usage.',
    subscription_sharing_usage_limit_exceeded: 'ChatGPT plan usage limit reached. Review Manage usage in Connections.',
    subscription_sharing_usage_unavailable: 'ChatGPT plan usage is temporarily unavailable.',
    subscription_sharing_user_unavailable: 'ChatGPT account information is temporarily unavailable.',
    subscription_sharing_unsupported_capability: 'This feature or model is unavailable through ChatGPT plan usage.',
    subscription_sharing_route_not_supported: 'This API route is unavailable through ChatGPT plan usage.',
    subscription_sharing_invalid_user: 'Reconnect this ChatGPT account in Connections.',
    chatpass_v2_scope_not_authorized: 'This ChatGPT data scope needs permission. Check the account grant in Connections.',
    chatpass_v2_invalid_authorization_context: 'This ChatGPT data scope needs permission. Check the account grant in Connections.',
  }
  const message = typeof code === 'string' && Object.hasOwn(modes, code) ? modes[code] : status === 401 || status === 403
    ? 'ChatGPT did not accept this account or its permissions.' : status === 429
      ? 'ChatGPT rate limit reached. Review Manage usage in Connections.'
      : status === 503 ? 'ChatGPT plan routing is temporarily unavailable.'
        : status >= 400 ? 'ChatGPT plan inference returned HTTP ' + status + '.' : 'ChatGPT plan inference did not complete.'
  return new ChatgptPlanError(
    message + (id && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? ' Request ' + id + '.' : ''),
    code === 'subscription_sharing_usage_limit_exceeded' || code === 'subscription_sharing_user_not_eligible',
  )
}

export async function readPlanResponse(response: Response): Promise<string> {
  const requestId = response.headers.get('x-request-id')
  if (!response.ok || !response.body) {
    const reader = response.body?.getReader()
    let code: unknown
    if (reader) {
      try {
        const decoder = new TextDecoder()
        let body = ''
        let length = 0
        while (length < 16000) {
          const chunk = await reader.read()
          if (chunk.done) break
          length += chunk.value.length
          if (length > 16000) break
          body += decoder.decode(chunk.value, { stream: true })
        }
        code = JSON.parse(body + decoder.decode())?.error?.code
      } catch { /* Admission errors may not have a structured code. */ }
      finally { await reader.cancel().catch(() => undefined) }
    }
    throw planError(response.status, code, requestId)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let length = 0
  const data: string[] = []
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > 4_000_000) throw new Error('ChatGPT plan response exceeded the size limit.')
      buffer += decoder.decode(chunk.value, { stream: true })
      const streamLines = buffer.split('\n')
      buffer = streamLines.pop() ?? ''
      for (const line of streamLines) {
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart().replace(/\r$/, ''))
        if ((line !== '' && line !== '\r') || !data.length) continue
        const eventData = data.splice(0).join('\n')
        if (eventData === '[DONE]') continue
        const event = JSON.parse(eventData)
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta
        if (event.type === 'response.completed') {
          const output = event.response?.output as { content?: { type: string; text?: string }[] }[] | undefined
          const final = output?.flatMap(item => item.content ?? []).filter(item => item.type === 'output_text').map(item => item.text ?? '').join('')
          const answer = (final?.trim() || text.trim())
          if (!answer) throw new Error('The ChatGPT response completed without text.')
          return answer
        }
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
          throw planError(response.status, event.response?.error?.code ?? event.code, requestId)
        }
      }
    }
    throw new Error('ChatGPT plan inference ended without a completed response.')
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function planResponse(model: string, key: string, prompt: string, signal: AbortSignal, format?: object, timeoutMs = 120_000): Promise<string> {
  const response = await fetch(origins['openai-plan'] + '/responses', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model, input: [{ role: 'user', content: prompt }], stream: true, store: false,
      ...(format ? { text: { format } } : {}),
    }),
  })
  return readPlanResponse(response)
}

async function dockerEndpoints(): Promise<Omit<Discovery, 'models'>[]> {
  const sockets = ['/var/run/docker.sock', join(homedir(), '.docker', 'run', 'docker.sock')]
  if (process.env.XDG_RUNTIME_DIR?.startsWith('/')) sockets.push(join(process.env.XDG_RUNTIME_DIR, 'docker.sock'))
  const list = promisify(execFile)
  const outputs = await Promise.allSettled(sockets.map(socket => list('docker', ['-H', 'unix://' + socket, 'ps',
    '--format', '{{.Image}}\t{{.Names}}\t{{.Ports}}'], { timeout: 1300, maxBuffer: 192_000, windowsHide: true })))
  const candidates = new Map<string, Omit<Discovery, 'models'>>()
  for (const output of outputs) {
    if (output.status !== 'fulfilled') continue
    for (const line of output.value.stdout.split('\n')) {
      const [image, name, ports] = line.split('\t')
      if (!ports || !name || !/(?:^|[/.:-])(?:vllm|ollama|sglang|llama[.-]cpp|localai)(?:[/.:-]|$)/i.test(image)) continue
      for (const port of ports.matchAll(/(?:^|,\s*)(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{1,5})->\d{1,5}\/tcp(?=,|$)/g)) {
        const address = port[1].startsWith('[') ? '[::1]' : '127.0.0.1'
        if (+port[2] > 0 && +port[2] <= 65535) {
          const baseUrl = 'http://' + address + ':' + port[2] + '/v1'
          candidates.set(baseUrl, { name, baseUrl, server: /(?:^|[/.:-])vllm(?:[/.:-]|$)/i.test(image) ? 'vllm' : undefined })
        }
      }
    }
  }
  return [...candidates.values()].slice(0, 24)
}

let localDiscovery: Promise<Discovery[]> | undefined
export function discover(containers = dockerEndpoints): Promise<Discovery[]> {
  return localDiscovery ??= discoverLocal(containers).finally(() => { localDiscovery = undefined })
}
async function discoverLocal(containersSource: typeof dockerEndpoints): Promise<Discovery[]> {
  const presets = [
    { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
    { name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
    { name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
    { name: 'Model gateway', baseUrl: 'http://127.0.0.1:4000/v1' },
    { name: 'Compatible server', baseUrl: 'http://127.0.0.1:8080/v1' },
  ]
  const probe = async (preset: Omit<Discovery, 'models'>) => {
    try {
      const models = (await listProviderModels({ kind: 'compatible', baseUrl: preset.baseUrl }, '', AbortSignal.timeout(1300))).map(model => model.id)
      return { ...preset, models }
    } catch (cause) {
      return cause instanceof Error && /HTTP (401|403)\b/.test(cause.message) ? { ...preset, name: 'Protected endpoint', models: [], requiresKey: true } : null
    }
  }
  const [defaultResults, containers] = await Promise.all([Promise.all(presets.map(probe)), containersSource()])
  const found = defaultResults.filter((item): item is Discovery => item !== null)
  const results = await Promise.all(containers.filter(candidate => !found.some(item => item.baseUrl === candidate.baseUrl)).map(probe))
  for (const item of found) item.server = containers.find(candidate => candidate.baseUrl === item.baseUrl)?.server
  return [...found, ...results.filter((item): item is Discovery => item !== null)]
}

export function modelJson(text: string): unknown {
  return JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, ''))
}
