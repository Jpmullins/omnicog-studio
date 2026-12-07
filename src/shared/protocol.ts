import type { AuditReviewCommand, AuditReviewReply } from "@omnicog/core/shared/audit-review"
import type { SocietyCommand, SocietyResult } from './society.js'
import type { AssistantCommand, AssistantResult } from './assistant.js'
import type { GitCommand, GitResult } from './git.js'
import type { ChatgptCommand, ChatgptResult } from './chatgpt-plan.js'
import type { WorkbenchCommand, WorkbenchReply } from './workbench-session.js'
import type { InstitutionControlCommand, InstitutionControlReply } from "@omnicog/core/shared/institution-control"
import type { ObserverCommand, ObserverResult } from "@omnicog/core/shared/observation"
import type { AppCommand, AppResult, AppServer } from "@omnicog/core/shared/mcp-apps"
import type { AgUiCommand, AgUiConnection } from './ag-ui.js'
import type { McpShareCommand, McpShareConnection, SwarmViewGrant } from "@omnicog/core/shared/mcp-swarm"
import type { SshWorkerCommand } from "@omnicog/core/shared/workers"
import type { SelectedRepository } from "@omnicog/core/shared/coding"
import type { Command, Provider, ProviderModel, ProviderRoute, Result, SavedProviderCommand, SavedProviderResult, Snapshot, SshModelEndpoint } from '@omnicog/core/shared/protocol'
import type { WorkerConfig } from "@omnicog/core/shared/workers"

export * from '@omnicog/core/shared/protocol'

export type BrowserTab = { id: string; url: string; title: string; loading: boolean; error?: string }
export type BrowserCommand =
  | { type: 'open'; url: string }
  | { type: 'navigate'; url: string }
  | { type: 'select' | 'close'; id: string }
  | { type: 'back' | 'forward' | 'reload' | 'stop' | 'capture' }
  | { type: 'bounds'; bounds: { x: number; y: number; width: number; height: number } | null }
export type BrowserState = { selected?: string; tabs: BrowserTab[] }
export type DesktopBridge = {
  auditReview(command: AuditReviewCommand): Promise<AuditReviewReply>
  society(command: SocietyCommand): Promise<SocietyResult>
  world?(command: import('./world.js').WorldCommand): Promise<import('./world.js').WorldResult>
  worldWork?(command: import('./world-work.js').WorldWorkCommand): Promise<import('./world-work.js').WorldWorkResult>
  worldEvolution?(command: import("./world-evolution.js").WorldEvolutionCommand): Promise<import("./world-evolution.js").WorldEvolutionResult>
  assistant(command: AssistantCommand): Promise<AssistantResult>
  snapshot(): Promise<Snapshot>
  workbench(command: WorkbenchCommand): Promise<WorkbenchReply>
  institutionControl(command: InstitutionControlCommand): Promise<InstitutionControlReply>
  command(command: Command, researchTab?: string): Promise<Result>
  connect(provider: Provider, key: string): Promise<Result>
  providerModels(route: ProviderRoute, key: string): Promise<ProviderModel[]>
  savedProvider(command: SavedProviderCommand): Promise<SavedProviderResult>
  browser(command?: BrowserCommand): Promise<BrowserState>
  onBrowser(listener: (state: BrowserState) => void): () => void
  git(command: GitCommand): Promise<GitResult>
  sshHosts(): Promise<string[]>
  sshModelEndpoints(host: string): Promise<SshModelEndpoint[]>
  chatgpt(command: ChatgptCommand): Promise<ChatgptResult>
  exportPlugin(grant?: SwarmViewGrant): Promise<{ directory?: string }>
  openPlugin(): Promise<void>
  watchState(listener: () => void): () => void
  observe(command: ObserverCommand): Promise<ObserverResult>
  mcpApps(command: AppCommand): Promise<AppResult>
  mcpShare(command: McpShareCommand): Promise<{ connection?: McpShareConnection }>
  onMcpApps(listener: (servers: AppServer[]) => void): () => void
  chooseCodingRepository(): Promise<SelectedRepository | undefined>
  agUi(command: AgUiCommand): Promise<{ connection?: AgUiConnection }>
  connectWorker(worker: WorkerConfig, token: string): Promise<Result>
  sshWorker(command: SshWorkerCommand): Promise<Result>
}
