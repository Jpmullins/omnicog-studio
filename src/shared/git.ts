import { z } from 'zod'

const gitIdentitySchema = z.object({
  name: z.string().trim().min(1).max(200).regex(/^[^<>\x00-\x1f\x7f]+$/),
  email: z.string().trim().max(254).regex(/^[^\s<>@\x00-\x1f\x7f]+@[^\s<>@\x00-\x1f\x7f]+$/),
})
export type GitIdentity = z.infer<typeof gitIdentitySchema>
export type GitCommitIdentity = { author: GitIdentity; committer: GitIdentity; source: 'git' | 'github' | 'entered' }
const branchName = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/)
const draftFields = {
  base: z.string().trim().min(1).max(1024).regex(/^[^\x00-\x20\x7f]+$/),
  title: z.string().trim().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/),
  body: z.string().max(20_000),
}
export type GitHubDraftInput = z.infer<z.ZodObject<typeof draftFields>>

export const gitCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('choose') }),
  z.strictObject({ type: z.literal('useForSwarm') }),
  z.strictObject({ type: z.literal('githubCreate'), name: z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    description: z.string().trim().max(350).default(''), private: z.boolean().default(true) }),
  z.object({ type: z.literal('refresh') }),
  z.object({ type: z.literal('diff') }),
  z.object({ type: z.literal('branch'), name: branchName }),
  z.strictObject({ type: z.literal('inspectSwarmBranch'), runId: z.uuid() }),
  z.strictObject({ type: z.literal('stageSwarmBranch'), runId: z.uuid(), branch: branchName }),
  z.strictObject({ type: z.literal('openSwarmBranch'), runId: z.uuid() }),
  z.object({ type: z.literal('stage'), paths: z.array(z.string().min(1).max(4096)).min(1).max(2000) }),
  z.object({ type: z.literal('commitIdentity') }),
  z.object({ type: z.literal('commit'), message: z.string().trim().min(1).max(8000), identity: gitIdentitySchema.optional() }),
  z.object({ type: z.literal('fetch') }),
  z.object({ type: z.literal('clone'), url: z.url({ protocol: /^https$/ }) }),
  z.object({ type: z.literal('pull') }),
  z.object({ type: z.literal('push') }),
  z.object({ type: z.literal('githubLogin'), clientId: z.string().trim().regex(/^[a-zA-Z0-9_]{8,150}$/) }),
  z.object({ type: z.literal('githubManagedConnect') }),
  z.object({ type: z.literal('githubCliConnect') }),
  z.object({ type: z.literal('githubCopyCode') }),
  z.object({ type: z.literal('githubCancel') }),
  z.object({ type: z.literal('githubLogout') }),
  z.object({ type: z.literal('githubSearch'), query: z.string().trim().max(256), scope: z.enum(['mine', 'all']).optional() }),
  z.object({ type: z.literal('githubWork'), query: z.string().trim().max(200) }),
  z.object({ type: z.literal('githubPullRequest'), url: z.url({ protocol: /^https$/ }).max(1000) }),
  z.strictObject({ type: z.literal('githubIssue'), url: z.url({ protocol: /^https$/ }).max(1000) }),
  z.strictObject({ type: z.literal('githubIssueComments'), url: z.url({ protocol: /^https$/ }).max(1000), page: z.number().int().min(2) }),
  z.strictObject({ type: z.literal('githubDraftContext') }),
  z.strictObject({ type: z.literal('githubDraftPreview'), contextId: z.uuid(), ...draftFields }),
  z.strictObject({ type: z.literal('githubDraft'), previewId: z.uuid() }),
  z.object({ type: z.literal('githubOpen'), url: z.url({ protocol: /^https$/ }) }),
])

export type GitCommand = z.infer<typeof gitCommandSchema>
export type GitStatus = {
  directory: string
  branch: string
  origin?: string
  changes: { path: string; status: string }[]
}
export type GitSearchResult = { name: string; description?: string; url: string; cloneUrl: string; private: boolean }
export type GitHubConnection = {
  login?: string; source?: 'app' | 'cli' | 'managed'; pending?: 'restore' | 'sign-in'; persistent?: boolean;
  userCode?: string; verificationUri?: string; error?: string;
}
export type GitHubWork = { number: number; title: string; url: string; status: string; kind: 'issue' | 'pull request' }
export type GitHubIssueComment = { id: number; author?: string; body: string; updatedAt: string; capturedAt: string }
export type GitHubIssueComments = { entries: GitHubIssueComment[]; nextPage?: number }
export type GitHubIssue = {
  repository: string; number: number; url: string; title: string; status: 'open' | 'closed'; author?: string
  body: string; updatedAt: string; capturedAt: string; commentCount: number; comments: GitHubIssueComments
}
export type PullRequestFile = {
  path: string
  previousPath?: string
  status: string
  additions: number
  deletions: number
  patch?: string
  complete: boolean
}
export type PullRequestReview = {
  repository: string
  number: number
  url: string
  title: string
  status: string
  baseRef: string
  headRef: string
  baseSha: string
  headSha: string
  mergeBaseSha: string
  changedFiles: number
  files: PullRequestFile[]
}
export type GitHubDraftContext = { id: string; repository: string; head: string; headSha: string; defaultBase: string; title: string }
export type GitHubDraftPreview = GitHubDraftInput & {
  id: string; repository: string; head: string; headSha: string; baseSha: string; commitsAhead: number
  files: { path: string; status: string; additions: number; deletions: number }[]
}
export type GitHubDraftReceipt = {
  repository: string; number: number; url: string; title: string; draft: boolean; headSha: string; baseSha: string
  revisionsMatch: boolean; existing?: true
}
export type SwarmBranch = { source: string; directory: string; revision: string; branch: string; files: number; exists: boolean }
export type GitResult = { cloned?: boolean; selectedRepository?: import("@omnicog/core/shared/coding").SelectedRepository; createdRepository?: GitSearchResult; status?: GitStatus; diff?: string; github?: GitHubConnection; repositories?: GitSearchResult[]; work?: GitHubWork[]; pullRequest?: PullRequestReview; issue?: GitHubIssue; issueComments?: GitHubIssueComments; commitIdentity?: GitCommitIdentity; swarmBranch?: SwarmBranch; draftContext?: GitHubDraftContext; draftPreview?: GitHubDraftPreview; draftReceipt?: GitHubDraftReceipt; message?: string }
