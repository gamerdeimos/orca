// Project-root filesystem identity verification, partitioned memory preparation,
// and isolation assessment for trusted-app dedicated project chats.
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentSessionHistoryDirection } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { Bot } from '#shared/bot-types'
import type {
  BotProjectFsSandboxStatus,
  BotProjectRootIdentity,
  ProjectChatIsolationGap
} from '#shared/bots/bot-trusted-app'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { InvalidArgumentError } from '../runtime/rpc/core'
import type { StoredProjectChatBinding, StoredProjectRootIdentity } from './bot-project-chat-store'
import { botProjectMemoryRelativePath } from './turns/bot-preamble'
import { botHomeFolder, localBotHomeFilesystem } from './workspaces/bot-home'

export const UNPINNED_ROOT_IDENTITY: BotProjectRootIdentity = {
  status: 'unpinned',
  pathSha256: null,
  dev: null,
  ino: null,
  birthtimeMs: null,
  verifiedAt: null
}

export function activeProfileId(runtime: OrcaRuntimeService): string {
  return runtime.parts.bots.getServedProfileId?.() ?? 'local-default'
}

export function resolveBotHomeDir(runtime: OrcaRuntimeService, bot: Pick<Bot, 'folder'>): string {
  return runtime.parts.bots.records.homeFolder?.(bot) ?? botHomeFolder(bot)
}

/** Resolves a directory's canonical realpath and OS filesystem identity (dev, ino, birthtimeMs). */
export async function probeProjectRootIdentity(
  projectRoot: string
): Promise<StoredProjectRootIdentity | null> {
  try {
    const resolved = await realpath(projectRoot)
    const info = await stat(resolved, { bigint: true })
    if (!info.isDirectory()) {
      return null
    }
    const normalizedPath = normalizeRuntimePathForComparison(resolved)
    const pathSha256 = createHash('sha256').update(normalizedPath).digest('hex')
    return {
      normalizedPath,
      pathSha256,
      dev: info.dev.toString(),
      ino: info.ino.toString(),
      birthtimeMs: Number(info.birthtimeNs / 1_000_000n),
      verifiedAt: Date.now()
    }
  } catch {
    return null
  }
}

/** Re-verifies a stored project root against live filesystem (dev, ino) and cross-project reuse. */
export async function verifyStoredProjectRoot(
  runtime: OrcaRuntimeService,
  botId: string,
  binding: StoredProjectChatBinding
): Promise<{
  verified: boolean
  identity: BotProjectRootIdentity
  verifiedRootPath: string | null
}> {
  const pinned = binding.projectRootIdentity
  if (!binding.projectRoot || !pinned) {
    return { verified: false, identity: { ...UNPINNED_ROOT_IDENTITY }, verifiedRootPath: null }
  }
  const conflict = await runtime.parts.bots.projectChats.findConflictingProjectRoot(
    botId,
    binding.projectId,
    pinned
  )
  if (conflict) {
    return {
      verified: false,
      identity: {
        status: 'reused_by_other_project',
        pathSha256: pinned.pathSha256,
        dev: pinned.dev,
        ino: pinned.ino,
        birthtimeMs: pinned.birthtimeMs,
        verifiedAt: pinned.verifiedAt
      },
      verifiedRootPath: null
    }
  }
  const live = await probeProjectRootIdentity(binding.projectRoot)
  if (!live) {
    return {
      verified: false,
      identity: {
        status: 'missing',
        pathSha256: pinned.pathSha256,
        dev: pinned.dev,
        ino: pinned.ino,
        birthtimeMs: pinned.birthtimeMs,
        verifiedAt: pinned.verifiedAt
      },
      verifiedRootPath: null
    }
  }
  const liveConflict = await runtime.parts.bots.projectChats.findConflictingProjectRoot(
    botId,
    binding.projectId,
    live
  )
  if (liveConflict) {
    return {
      verified: false,
      identity: {
        status: 'reused_by_other_project',
        pathSha256: live.pathSha256,
        dev: live.dev,
        ino: live.ino,
        birthtimeMs: live.birthtimeMs,
        verifiedAt: live.verifiedAt
      },
      verifiedRootPath: null
    }
  }
  if (live.dev !== pinned.dev || live.ino !== pinned.ino) {
    return {
      verified: false,
      identity: {
        status: 'mismatch',
        pathSha256: live.pathSha256,
        dev: live.dev,
        ino: live.ino,
        birthtimeMs: live.birthtimeMs,
        verifiedAt: live.verifiedAt
      },
      verifiedRootPath: null
    }
  }
  return {
    verified: true,
    identity: {
      status: 'verified',
      pathSha256: live.pathSha256,
      dev: live.dev,
      ino: live.ino,
      birthtimeMs: live.birthtimeMs,
      verifiedAt: live.verifiedAt
    },
    verifiedRootPath: binding.projectRoot
  }
}

export async function ensurePartitionedProjectMemoryFile(
  runtime: OrcaRuntimeService,
  bot: Bot,
  projectId: string,
  projectName?: string
): Promise<void> {
  const homeDir = resolveBotHomeDir(runtime, bot)
  const memoryPath = join(homeDir, botProjectMemoryRelativePath(projectId))
  await localBotHomeFilesystem.makeDirectory(dirname(memoryPath))
  const header = projectName?.trim()
    ? `# Project Memory: ${projectName.trim()} (${projectId})\n`
    : `# Project Memory (${projectId})\n`
  // Exclusive write preserves any notes already written for this project.
  await localBotHomeFilesystem.writeText(memoryPath, `${header}\n`, { exclusive: true })
}

export const UNBOUND_FS_SANDBOX_STATUS: BotProjectFsSandboxStatus = {
  level: 'none',
  osKernelEnforced: false,
  reason: 'Project chat is not bound to a verified project root.'
}

export async function assessProjectChatIsolation(
  runtime: OrcaRuntimeService,
  bot: Bot,
  binding: StoredProjectChatBinding,
  chatRow: BotChatRow | undefined
): Promise<{
  routeIsolated: boolean
  memoryIsolated: boolean
  projectRootVerified: boolean
  projectRootIdentity: BotProjectRootIdentity
  fsSandbox: BotProjectFsSandboxStatus
  isolated: boolean
  isolationGaps: ProjectChatIsolationGap[]
}> {
  const isHome =
    chatRow?.home === true ||
    binding.chatId === bot.chatSessionId ||
    binding.sessionId === bot.chatSessionId
  const sharedByOtherProject = await runtime.parts.bots.projectChats.hasOtherProjectUsingChat(
    bot.id,
    binding.chatId,
    binding.projectId
  )
  const routeIsolated = Boolean(chatRow) && !isHome && !sharedByOtherProject
  const memoryPath = join(
    resolveBotHomeDir(runtime, bot),
    botProjectMemoryRelativePath(binding.projectId)
  )
  const memoryMissing = await localBotHomeFilesystem.fileMissing(memoryPath)
  const memoryIsolated = routeIsolated && !memoryMissing
  const rootCheck = await verifyStoredProjectRoot(runtime, bot.id, binding)
  const isolationGaps: ProjectChatIsolationGap[] = []
  if (!routeIsolated) {
    isolationGaps.push('route_not_isolated')
  }
  if (!memoryIsolated) {
    isolationGaps.push('shared_bot_memory_not_partitioned')
  }
  if (!rootCheck.verified) {
    isolationGaps.push('project_root_not_verified')
  }
  // Honest boundary: DSH tool-level write guards enforce verified projectRoot on file tools,
  // but non-admin Windows OS-kernel FS sandboxing for arbitrary Node/ACP grandchildren is not enforced.
  isolationGaps.push('project_root_fs_sandbox_not_enforced')
  const fsSandbox: BotProjectFsSandboxStatus =
    rootCheck.verified && bot.agent === 'dsh'
      ? {
          level: 'dsh-tool-guard',
          osKernelEnforced: false,
          reason:
            'DSH workspace-write policy and tools/pre-execute path guard are active for verified projectRoot; OS-kernel enforcement stays false on non-admin Windows.'
        }
      : {
          level: 'none',
          osKernelEnforced: false,
          reason: rootCheck.verified
            ? 'OS-kernel filesystem write sandboxing is not enforced for non-admin Windows child processes.'
            : 'Project root is not verified; filesystem write guard is inactive.'
        }
  return {
    routeIsolated,
    memoryIsolated,
    projectRootVerified: rootCheck.verified,
    projectRootIdentity: rootCheck.identity,
    fsSandbox,
    isolated: isolationGaps.length === 0,
    isolationGaps
  }
}

export function formatHistoryCursor(cursor: AgentJournalCursor | null | undefined): string | null {
  return cursor ? `${cursor.epoch}:${cursor.sequence}` : null
}

export function parseHistoryCursor(raw: string | undefined): AgentJournalCursor | undefined {
  if (raw === undefined) {
    return undefined
  }
  const match = /^(.+):(\d+)$/.exec(raw.trim())
  if (!match) {
    throw new InvalidArgumentError(
      'Invalid history cursor. Expected "<epoch>:<sequence>" from a previous read response.'
    )
  }
  const epoch = match[1]!
  const sequence = Number(match[2]!)
  if (!epoch || !Number.isSafeInteger(sequence) || sequence < 0) {
    throw new InvalidArgumentError(
      'Invalid history cursor. Expected "<epoch>:<sequence>" with a non-negative integer sequence.'
    )
  }
  return { epoch, sequence }
}

export function normalizeHistoryDirection(
  raw: 'tail' | 'before' | 'after' | 'older' | 'newer' | undefined,
  cursor: AgentJournalCursor | undefined
): AgentSessionHistoryDirection {
  const direction: AgentSessionHistoryDirection =
    raw === 'older' ? 'before' : raw === 'newer' ? 'after' : (raw ?? 'tail')
  if ((direction === 'before' || direction === 'after') && !cursor) {
    throw new InvalidArgumentError(`--direction ${direction} requires --cursor <epoch>:<sequence>.`)
  }
  return direction
}
