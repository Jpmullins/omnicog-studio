import type { Discovery, Provider } from './protocol.js'
import { providerSchema } from './protocol.js'

export function defaultLocalThinking(endpoint: Discovery | undefined, baseUrl: string, model: string) {
  return endpoint?.server === 'vllm' && endpoint.baseUrl === baseUrl && /(?:^|[/_-])qwen3[.\d-]/i.test(model)
    ? 'disabled' : 'default'
}

/** Auto-selection is limited to validated catalogs on literal loopback addresses. */
export function localModelEndpoints(endpoints: Discovery[]): Discovery[] {
  const found = new Map<string, Discovery>()
  for (const endpoint of endpoints) {
    if (!URL.canParse(endpoint.baseUrl)) continue
    const url = new URL(endpoint.baseUrl)
    if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) continue
    const baseUrl = endpoint.baseUrl.replace(/\/+$/, '')
    const models = endpoint.models.flatMap(id => { const parsed = providerSchema.shape.model.safeParse(id);return parsed.success ? [parsed.data] : [] })
    const prior = found.get(baseUrl)
    found.set(baseUrl, { ...endpoint, baseUrl, models: [...new Set([...(prior?.models ?? []), ...models])], server: endpoint.server ?? prior?.server })
    if (found.size >= 32) break
  }
  return [...found.values()]
}

export function discoveredProviders(endpoints: Discovery[]): Provider[] {
  return localModelEndpoints(endpoints).filter(endpoint => !endpoint.requiresKey).flatMap(endpoint => endpoint.models.flatMap(model => {
    const candidate = providerSchema.safeParse({ id: crypto.randomUUID(), kind: 'compatible', name: endpoint.name, baseUrl: endpoint.baseUrl, model,
      thinking: defaultLocalThinking(endpoint, endpoint.baseUrl, model) === 'disabled' ? 'disabled' : undefined })
    return candidate.success ? [candidate.data] : []
  }))
}
