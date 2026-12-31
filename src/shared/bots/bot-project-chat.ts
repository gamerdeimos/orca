// Project-scoped dedicated non-Home chat binding, root identity, and worker contract types.
// Pure shared module (no Node-only imports).

export const PROJECT_CHAT_ID_HEX_PATTERN = /^[0-9a-fA-F]{64}$/
export const PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export const PROJECT_CHAT_ISOLATION_GAPS = [
  'project_chat_not_bound',
  'route_not_isolated',
  'shared_bot_memory_not_partitioned',
  'project_root_not_verified',
  'project_root_fs_sandbox_not_enforced'
] as const

export type ProjectChatIsolationGap = (typeof PROJECT_CHAT_ISOLATION_GAPS)[number]

export type ProjectRootIdentityStatus =
  | 'verified'
  | 'unpinned'
  | 'missing'
  | 'mismatch'
  | 'reused_by_other_project'

export type BotProjectRootIdentity = {
  status: ProjectRootIdentityStatus
  /** SHA-256 hex of canonical normalized realpath; never exposes raw unverified paths. */
  pathSha256: string | null
  /** Filesystem volume/device id as string (from stat bigint). */
  dev: string | null
  /** Filesystem inode / NTFS file reference id as string (from stat bigint). */
  ino: string | null
  birthtimeMs: number | null
  verifiedAt: number | null
}

/** Normalizes a validated 64-hex project identifier to canonical lowercase form. */
export function normalizeProjectChatId(projectId: string): string {
  return projectId.trim().toLowerCase()
}

export type BotProjectChatWorkerSummary = {
  chatId: string | null
  dispatchId: string
  workerSessionId: string | null
  taskId: string | null
  runId: string | null
  host: string
  status: string
  settled: boolean
  failed: boolean
  role: string | null
  title: string | null
  agent: string | null
  at: number | null
}

export type BotProjectFsSandboxLevel = 'dsh-tool-guard' | 'none'

export type BotProjectFsSandboxStatus = {
  level: BotProjectFsSandboxLevel
  /** True only when an OS-kernel boundary blocks arbitrary grandchild writes outside projectRoot. */
  osKernelEnforced: boolean
  /** Human-readable explanation of active enforcement and any OS-level gap. */
  reason: string
}

export type BotProjectChatResult = {
  bound: boolean
  profileId: string
  botId: string | null
  projectId: string
  chatId: string | null
  sessionId: string | null
  generation: number
  closed: boolean
  /** True only when route, shared-memory, project-root filesystem, and worker boundaries are all proven enforced. */
  isolated: boolean
  /** True when the binding points to a dedicated non-Home chat owned by this bot and unused by other projects. */
  routeIsolated: boolean
  /** True when the project chat uses its partitioned per-project MEMORY.md instead of the bot's shared MEMORY.md. */
  memoryIsolated: boolean
  /** True only when the bound project root exists on disk, matches its pinned filesystem (dev, ino), and is not reused by another project. */
  projectRootVerified: boolean
  projectRootIdentity: BotProjectRootIdentity
  /** Honest filesystem sandbox status (tool-level guard vs OS-kernel enforcement). */
  fsSandbox: BotProjectFsSandboxStatus
  isolationGaps: ProjectChatIsolationGap[]
  workers: BotProjectChatWorkerSummary[]
}

export type BotProjectChatReadResult = {
  profileId: string
  botId: string
  projectId: string
  chatId: string
  sessionId: string
  generation: number
  closed: boolean
  projectRootVerified: boolean
  projectRootIdentity: BotProjectRootIdentity
  items: unknown[]
  nextCursor: string | null
  hasOlder: boolean
  hasNewer: boolean
  hasMore: boolean
}

export type BotProjectChatSendResult = {
  profileId: string
  botId: string
  projectId: string
  chatId: string
  sessionId: string
  generation: number
  accepted: boolean
  outcome: unknown
  fingerprint: string
}

export type BotProjectChatWorkerStartResult = {
  profileId: string
  botId: string
  projectId: string
  chatId: string
  generation: number
  dispatchId: string
  taskId: string | null
  runId: string | null
  workerSessionId: string | null
  role: string | null
  agent: string | null
  model: string | null
  effort: string | null
  host: string
  status: string
}

export type BotProjectChatWorkerReadResult = {
  profileId: string
  botId: string
  projectId: string
  chatId: string
  generation: number
  worker: BotProjectChatWorkerSummary
  transcript: { agent: string; path: string } | null
  items: unknown[]
  nextCursor: string | null
  hasOlder: boolean
  hasNewer: boolean
  hasMore: boolean
}

export type BotProjectChatStopResult = {
  profileId: string
  botId: string
  projectId: string
  chatId: string
  sessionId: string
  generation: number
  target: 'worker' | 'chat'
  dispatchId: string | null
  state: string
  confirmed: boolean
  unknown: boolean
  alreadySettled: boolean
  processAction: string
  reason?: string
}
