/** Subscription planning and metered institutional execution are separate capabilities. */
export function institutionModelIssue(provider?: { kind?: string; available?: boolean }): string | undefined {
  if (!provider) return 'Connect a model for this agent.'
  if (provider.kind === 'openai-plan') return 'ChatGPT subscriptions can power the assistant and ordinary swarms. Institutional agents need a local model or API connection with token accounting.'
  if (provider.available === false) return 'Reconnect this model before assigning it to an institutional agent.'
  return undefined
}

export function preferredInstitutionModel<T extends { id: string; kind?: string; available?: boolean }>(providers: T[], preferredId?: string): T | undefined {
  return providers.find(provider => provider.id === preferredId && !institutionModelIssue(provider)) ?? providers.find(provider => !institutionModelIssue(provider))
}
