import { EventType } from '@ag-ui/core'
import type { AGUIEvent } from '@ag-ui/core'
import { observationBounds } from "@omnicog/core/shared/observation"
import type { Observation, ObservedAgent } from "@omnicog/core/shared/observation"
import type { Workspace } from "@omnicog/core/shared/workspace"
import { workspaceAgentMatches, workspaceLiveData } from "@omnicog/core/shared/workspace"

const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const normalize = (value?: string) => value?.trim().toLowerCase()
const historyTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'long', timeZone: 'UTC' })
type TextComponent = { id: string; component: 'Text'; text: string | { '@path': string }; variant?: 'body' | 'caption' }
type Component = TextComponent
  | { id: string; component: 'Row' | 'Column'; children: string[] }
  | { id: string; component: 'Card'; child: string }
  | { id: string; component: 'List'; children: { path: string; componentId: string } }

function text(id: string, value: TextComponent['text'], variant?: TextComponent['variant']): TextComponent {
  return { id, component: 'Text', text: value, variant }
}

export function swarmSurface(runId: string, components: object[], data: object): AGUIEvent {
  const surfaceId = 'omnicog_' + runId.replaceAll('-', '_')
  return {
    type: EventType.ACTIVITY_SNAPSHOT, messageId: runId + ':surface', activityType: 'a2ui-surface', replace: true,
    content: { a2ui_operations: [
      { version: '1.0', createSurface: { surfaceId, catalogId } },
      { version: '1.0', updateComponents: { surfaceId, components } },
      { version: '1.0', updateDataModel: { surfaceId, path: '/', value: data } },
    ] },
  }
}

export function portableWorkspace(workspace: Workspace, observation: Observation, status: string) {
  const components: Component[] = []
  const panels: Record<string, { label: string; rows: { title: string; detail: string }[] }> = {}
  const deliverables: Record<string, { title: string; body: string; display: string }> = {}
  // Uppercase separators cannot occur in a saved workspace's IDs.
  function group(id: string, title: string, child: string) {
    const heading = 'ViewZ' + id + 'Ztitle'
    components.push({ id, component: 'Column', children: [heading, child] }, text(heading, title))
  }
  function panel(id: string, title: string, rows: { title: string; detail: string }[], empty: string) {
    const prefix = 'PanelZ' + id + 'Z'
    panels[id] = { label: rows.length ? '' : empty, rows }
    const heading = prefix + 'heading'
    const body = prefix + 'body'
    const entry = prefix + 'entry'
    group(id, title, body)
    components.push(
      { id: body, component: 'Column', children: [heading, prefix + 'list'] },
      text(heading, { '@path': '/panels/' + id + '/label' }, 'caption'),
      { id: prefix + 'list', component: 'List', children: { path: '/panels/' + id + '/rows', componentId: entry } },
      { id: entry, component: 'Column', children: [entry + '_title', entry + '_detail'] },
      text(entry + '_title', { '@path': 'title' }, 'caption'),
      text(entry + '_detail', { '@path': 'detail' }),
    )
  }
  const names = new Map(observation.agents.map(agent => [agent.id, agent.name]))
  for (const item of workspace.messages[1].updateComponents.components) {
    switch (item.component) {
      case 'Row':
      case 'Column':
        components.push(item)
        break
      case 'Card': {
        if (!item.title) { components.push({ id: item.id, component: 'Card', child: item.child }); break }
        const child = 'CardZ' + item.id
        components.push({ id: item.id, component: 'Card', child })
        group(child, item.title, item.child)
        break
      }
      case 'Text':
        components.push(text(item.id, item.text, item.variant === 'caption' ? 'caption' : undefined))
        break
      case 'Metric': {
        const value = 'MetricZ' + item.id
        group(item.id, item.title, value)
        components.push(text(value, item.value))
        break
      }
      case 'SwarmMap':
      case 'AgentRoster': {
        const by = item.component === 'AgentRoster' ? item.groupBy : undefined
        const agents = observation.agents.filter(agent => workspaceAgentMatches(agent, item))
        const key = (agent: ObservedAgent) => by === 'model' ? agent.model : by === 'lane' ? agent.group : by === 'state' ? agent.state : undefined
        if (by) agents.sort((a, b) => (key(a) ?? '').localeCompare(key(b) ?? ''))
        panel(item.id, item.title ?? 'Agent roster', agents.slice(0, 15).map(agent => ({
          title: [key(agent), agent.name].filter(Boolean).join(' · '),
          detail: [agent.state, agent.group, agent.model].filter(Boolean).join(' · '),
        })), 'No agents match this view.')
        break
      }
      case 'MessageBoard': {
        const channel = observation.channels.find(entry => !item.channel || normalize(entry.id) === normalize(item.channel) || normalize(entry.name) === normalize(item.channel))
        const posts = observation.messages.filter(message => message.channel === channel?.id)
        panel(item.id, item.title ?? 'Message board', posts.slice(-8).reverse().map(post => ({
          title: post.author + ' → ' + (post.to ? names.get(post.to) ?? post.to : 'Swarm'),
          detail: post.text.slice(0, 700),
        })), 'No messages in this view.')
        break
      }
      case 'ReplayTimeline': {
        const { begin, end } = observationBounds(observation)
        const detail = 'HistoryZ' + item.id
        group(item.id, item.title ?? 'Replay timeline', detail)
        components.push(text(detail, end > begin ? historyTime.formatRange(begin, end) : 'Swarm history will appear here.', 'caption'))
        break
      }
      case 'GuidanceComposer': {
        const detail = 'GuidanceZ' + item.id
        group(item.id, item.title ?? 'Swarm guidance', detail)
        components.push(text(detail, 'Send guidance from the Omnicog desktop app.', 'caption'))
        break
      }
      case 'SourceEvidence': {
        const pages = (observation.research?.visits ?? []).filter(visit => visit.page).slice(-8).map(visit => ({
          title: visit.page?.title || names.get(visit.agent) || visit.agent,
          detail: visit.page!.url, at: Date.parse(visit.finishedAt ?? visit.at),
        }))
        const tools = observation.mcpReceipts?.slice(-8).map(receipt => ({
          title: receipt.title + ' · ' + (names.get(receipt.task) ?? receipt.task),
          detail: receipt.server + ' · ' + receipt.status,
          at: receipt.finishedAt ?? receipt.requestedAt,
        })) ?? []
        panel(item.id, item.title ?? 'Source evidence', [...pages, ...tools].sort((first, second) => second.at - first.at).slice(0, 8), 'No evidence at this point.')
        break
      }
      case 'VerifiedDeliverable': {
        const result = observation.deliverable
        const bodyText = result?.text ?? 'No verified deliverable at this point.'
        deliverables[item.id] = {
          title: item.title ?? result?.title ?? 'Verified deliverable',
          body: bodyText,
          // A basic catalog Markdown renderer can swallow checklist entries as link references.
          display: bodyText.replace(/^([ \t]*(?:(?:>|[-+*]|\d+[.)])[ \t]+)*)(\[[^\]\r\n]+\]:)/gm, '$1\\$2'),
        }
        const body = 'DeliverableZ' + item.id + 'Zbody'
        const heading = 'DeliverableZ' + item.id + 'Ztitle'
        components.push({ id: item.id, component: 'Column', children: [heading, body] },
          text(heading, { '@path': '/deliverables/' + item.id + '/title' }),
          text(body, { '@path': '/deliverables/' + item.id + '/display' }))
        break
      }
      case 'McpApp':
        components.push(text(item.id, (item.title ? item.title + ' · ' : '') + 'Open this MCP App in Omnicog.'))
        break
    }
  }
  return swarmSurface(observation.id, components, { ...workspaceLiveData(observation, status), panels, deliverables })
}
