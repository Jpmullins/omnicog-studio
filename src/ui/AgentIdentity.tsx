import { Bot, ShieldCheck, UserRound, Workflow } from 'lucide-react'
import type { ObservedAgent, ObservedState } from "@omnicog/core/shared/observation"

export const agentStateLabel: Record<ObservedState, string> = {
  running: 'Working', waiting: 'Standing by', queued: 'Queued', blocked: 'Needs attention', interrupted: 'Interrupted',
  complete: 'Complete', retired: 'Retired', offline: 'Offline', unknown: 'Unknown',
}

export function agentStateTone(state: ObservedState) {
  if (state === 'running') return 'working'
  if (state === 'blocked' || state === 'interrupted' || state === 'offline') return 'attention'
  return state === 'complete' ? 'done' : 'waiting'
}

export function AgentIcon({ agent, size = 18 }: { agent: ObservedAgent; size?: number }) {
  const Icon = agent.id === 'you' ? UserRound : agent.id === 'coordinator' ? Workflow
    : agent.kind === 'verifier' ? ShieldCheck : Bot
  return <Icon size={size} aria-hidden="true" />
}
