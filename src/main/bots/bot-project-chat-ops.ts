// Project-scoped dedicated non-Home chat binding and generation-fenced read/send operations
// for trusted local apps sharing a real bot.
import type { z } from 'zod'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import {
  normalizeProjectChatId,
  type BotProjectChatReadResult,
  type BotProjectChatResult,
  type BotProjectChatSendResult,
  type BotProjectChatWorkerSummary
} from '#shared/bots/bot-trusted-app'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type {
  BotTrustedAppEnsureProjectChatParams,
  BotTrustedAppInspectProjectChatParams,
  BotTrustedAppReadProjectChatParams,
  BotTrustedAppSendProjectChatParams
} from '#shared/rpc-contract/bots-trusted-app-params'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { readBotChats } from '../runtime/rpc/methods/bots/chats/chat-list'
import { buildBotSessionMapping } from './bot-binding-mapping'
import {
  activeProfileId,
  assessProjectChatIsolation,
  ensurePartitionedProjectMemoryFile,
  formatHistoryCursor,
  normalizeHistoryDirection,
  parseHistoryCursor,
  probeProjectRootIdentity,
  UNBOUND_FS_SANDBOX_STATUS,
  UNPINNED_ROOT_IDENTITY,
  verifyStoredProjectRoot
} from './bot-project-chat-root'
export { formatHistoryCursor, normalizeHistoryDirection, parseHistoryCursor }
import { DSH_DEFAULT_BOT_MODEL } from '../dsh/zrdsh-model-catalog'
import {
  ProjectChatScopeError,
  projectChatBindingKey,
  type StoredProjectChatBinding,
  type StoredProjectRootIdentity
} from './bot-project-chat-store'
import { findBotByExternalBinding } from './bot-trusted-app-ensure'
import { requireStructuredHost, runtimeBotChats, startBotSession } from './chats/bot-chat-session'

type InspectParams = z.infer<typeof BotTrustedAppInspectProjectChatParams>
type EnsureParams = z.infer<typeof BotTrustedAppEnsureProjectChatParams>
type ReadParams = z.infer<typeof BotTrustedAppReadProjectChatParams>
type SendParams = z.infer<typeof BotTrustedAppSendProjectChatParams>

const ensureProjectLocks = new Map<string, Promise<void>>()

function buildProjectChatTitle(projectId: string, projectName?: string): string {
  const shortId = projectId.slice(0, 8)
  const trimmed = projectName?.trim()
  return trimmed ? `${trimmed} [${shortId}]` : `Project ${shortId}`
}

function buildUnboundProjectChatResult(
  profileId: string,
  botId: string | null,
  projectId: string
): BotProjectChatResult {
  return {
    bound: false,
    profileId,
    botId,
    projectId,
    chatId: null,
    sessionId: null,
    generation: 0,
    closed: false,
    isolated: false,
    routeIsolated: false,
    memoryIsolated: false,
    projectRootVerified: false,
    projectRootIdentity: { ...UNPINNED_ROOT_IDENTITY },
    fsSandbox: { ...UNBOUND_FS_SANDBOX_STATUS },
    isolationGaps: ['project_chat_not_bound'],
    workers: []
  }
}

/** Authenticates trusted app token (or local built-in zero-click trust) + namespace first, then enforces bot ownership. */
async function resolveAuthorizedProjectBot(
  runtime: OrcaRuntimeService,
  params: {
    appId: string
    appToken?: string
    externalKey: string
    botId?: string
  },
  options: { requireBoundBot: boolean; allowBuiltinZeroClick?: boolean }
): Promise<Bot | null> {
  await runtime.parts.bots.trustedApps.authenticate({
    appId: params.appId,
    appToken: params.appToken,
    externalKey: params.externalKey,
    allowBuiltinZeroClick: options.allowBuiltinZeroClick
  })
  const bots = runtime.parts.bots.records.list()
  const boundBot = findBotByExternalBinding(bots, params.appId, params.externalKey)
  if (params.botId) {
    const requested = bots.find((entry) => entry.id === params.botId)
    if (requested) {
      if (
        !requested.externalBinding ||
        requested.externalBinding.appId !== params.appId ||
        requested.externalBinding.externalKey !== params.externalKey
      ) {
        throw new ProjectChatScopeError(
          'project_chat_scope_denied',
          `Bot "${params.botId}" is not bound to trusted app "${params.appId}" and external key "${params.externalKey}". Manually selected bots without matching external bindings cannot be used with project-chat commands.`
        )
      }
      return requested
    }
    if (boundBot && boundBot.id !== params.botId) {
      throw new ProjectChatScopeError(
        'project_chat_scope_denied',
        `Requested bot "${params.botId}" does not match the bot bound to (${params.appId}, ${params.externalKey}).`
      )
    }
  }
  if (!boundBot && options.requireBoundBot) {
    throw new ProjectChatScopeError(
      'project_chat_not_bound',
      `No bot is bound to (${params.appId}, ${params.externalKey}). Run \`orca bot ensure\` first.`
    )
  }
  return boundBot ?? null
}

export async function listProjectChatWorkers(
  runtime: OrcaRuntimeService,
  bot: Bot,
  binding: StoredProjectChatBinding
): Promise<BotProjectChatWorkerSummary[]> {
  const { sessionMapping } = await buildBotSessionMapping(runtime, bot, { ensureHomeChat: false })
  return sessionMapping.workers
    .filter((worker) => worker.chatId === binding.chatId || worker.chatId === binding.sessionId)
    .map((worker) => ({
      chatId: worker.chatId,
      dispatchId: worker.dispatchId,
      workerSessionId: worker.workerSessionId,
      taskId: worker.taskId,
      runId: worker.runId,
      host: worker.host,
      status: worker.status,
      settled: worker.settled,
      failed: worker.failed,
      role: binding.workerRoles[worker.dispatchId] ?? null,
      title: worker.title,
      agent: worker.agent,
      at: worker.at
    }))
}

async function buildBoundProjectChatResult(
  runtime: OrcaRuntimeService,
  bot: Bot,
  binding: StoredProjectChatBinding
): Promise<BotProjectChatResult> {
  const chatRows = await readBotChats(runtime, bot, null, true)
  const chatRow = chatRows.find((row) => row.id === binding.chatId || row.id === binding.sessionId)
  const isolation = await assessProjectChatIsolation(runtime, bot, binding, chatRow)
  const workers = await listProjectChatWorkers(runtime, bot, binding)
  return {
    bound: true,
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    sessionId: binding.sessionId,
    generation: binding.generation,
    closed: chatRow ? chatRow.closed : true,
    isolated: isolation.isolated,
    routeIsolated: isolation.routeIsolated,
    memoryIsolated: isolation.memoryIsolated,
    projectRootVerified: isolation.projectRootVerified,
    projectRootIdentity: isolation.projectRootIdentity,
    fsSandbox: isolation.fsSandbox,
    isolationGaps: isolation.isolationGaps,
    workers
  }
}

export async function requireFencedProjectChat(
  runtime: OrcaRuntimeService,
  params: {
    appId: string
    appToken?: string
    externalKey: string
    botId?: string
    projectId: string
    chatId: string
    generation: number
  },
  options: { requireOpen: boolean; allowBuiltinZeroClick?: boolean }
): Promise<{
  bot: Bot
  binding: StoredProjectChatBinding
  chatRow: BotChatRow | undefined
  closed: boolean
}> {
  const bot = await resolveAuthorizedProjectBot(runtime, params, {
    requireBoundBot: true,
    allowBuiltinZeroClick: options.allowBuiltinZeroClick
  })
  if (!bot) {
    throw new ProjectChatScopeError('project_chat_not_bound', 'Bound bot not found.')
  }
  const projectId = normalizeProjectChatId(params.projectId)
  const binding = await runtime.parts.bots.projectChats.get({
    appId: params.appId,
    externalKey: params.externalKey,
    botId: bot.id,
    projectId
  })
  if (!binding) {
    throw new ProjectChatScopeError(
      'project_chat_not_bound',
      `Project "${projectId}" has no dedicated chat bound under (${params.appId}, ${params.externalKey}).`
    )
  }
  if (binding.generation !== params.generation) {
    throw new ProjectChatScopeError(
      'project_chat_generation_stale',
      `Project chat generation ${params.generation} is stale; current generation is ${binding.generation}.`
    )
  }
  if (binding.chatId !== params.chatId && binding.sessionId !== params.chatId) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      `Chat "${params.chatId}" does not match the active dedicated chat for project "${projectId}".`
    )
  }
  const chatRows = await readBotChats(runtime, bot, null, true)
  const chatRow = chatRows.find((row) => row.id === binding.chatId || row.id === binding.sessionId)
  const isHome =
    chatRow?.home === true ||
    binding.chatId === bot.chatSessionId ||
    binding.sessionId === bot.chatSessionId
  if (isHome) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      'Project chat operations are refused against the bot Home Chat; bind a dedicated non-Home project chat.'
    )
  }
  const closed = chatRow ? chatRow.closed : true
  if (options.requireOpen && closed) {
    throw new ProjectChatScopeError(
      'project_chat_closed',
      `Dedicated project chat "${binding.chatId}" (generation ${binding.generation}) is closed. Re-run \`orca bot project ensure --replace\` to open a new generation.`
    )
  }
  return { bot, binding, chatRow, closed }
}

/** Inspects project chat binding metadata, isolation status, and project-scoped workers. */
export async function inspectProjectChat(
  runtime: OrcaRuntimeService,
  params: InspectParams,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatResult> {
  const projectId = normalizeProjectChatId(params.projectId)
  const profileId = activeProfileId(runtime)
  const bot = await resolveAuthorizedProjectBot(runtime, params, {
    requireBoundBot: false,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  if (!bot) {
    return buildUnboundProjectChatResult(profileId, null, projectId)
  }
  const binding = await runtime.parts.bots.projectChats.get({
    appId: params.appId,
    externalKey: params.externalKey,
    botId: bot.id,
    projectId
  })
  if (!binding) {
    return buildUnboundProjectChatResult(profileId, bot.id, projectId)
  }
  return buildBoundProjectChatResult(runtime, bot, binding)
}

/** Idempotently binds a dedicated non-Home native chat for a project; `--replace` advances generation without deleting history. */
export async function ensureProjectChat(
  runtime: OrcaRuntimeService,
  params: EnsureParams,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatResult> {
  runtime.parts.bots.records.assertEnabled()
  const bot = await resolveAuthorizedProjectBot(runtime, params, {
    requireBoundBot: true,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  if (!bot) {
    throw new ProjectChatScopeError('project_chat_not_bound', 'Bound bot not found.')
  }
  const projectId = normalizeProjectChatId(params.projectId)
  const lockKey = projectChatBindingKey({
    appId: params.appId,
    externalKey: params.externalKey,
    botId: bot.id,
    projectId
  })
  return runKeyedSerializedOperation(ensureProjectLocks, lockKey, async () => {
    const existing = await runtime.parts.bots.projectChats.get({
      appId: params.appId,
      externalKey: params.externalKey,
      botId: bot.id,
      projectId
    })
    let probedRoot: StoredProjectRootIdentity | undefined
    if (params.projectRoot) {
      const candidate = await probeProjectRootIdentity(params.projectRoot)
      if (!candidate) {
        throw new InvalidArgumentError(
          `Project root "${params.projectRoot}" does not exist or is not a readable directory.`
        )
      }
      const conflict = await runtime.parts.bots.projectChats.findConflictingProjectRoot(
        bot.id,
        projectId,
        candidate
      )
      if (conflict) {
        throw new ProjectChatScopeError(
          'project_chat_scope_denied',
          `Project root path or filesystem identity is already bound to another project (${conflict.projectId}). Refusing path reuse.`
        )
      }
      probedRoot = candidate
    }
    if (
      existing &&
      (params.replace !== true ||
        (params.retryRequestId !== undefined &&
          existing.lastReplaceRetryRequestId === params.retryRequestId))
    ) {
      let current = existing
      if (probedRoot && params.projectRoot) {
        if (!existing.projectRootIdentity) {
          current =
            (await runtime.parts.bots.projectChats.updateVerifiedProjectRoot(
              {
                appId: params.appId,
                externalKey: params.externalKey,
                botId: bot.id,
                projectId
              },
              params.projectRoot,
              probedRoot,
              params.projectName
            )) ?? existing
        } else if (
          existing.projectRootIdentity.dev === probedRoot.dev &&
          existing.projectRootIdentity.ino === probedRoot.ino
        ) {
          // Same filesystem directory (dev+ino matches): safe update after project rename/move on same volume.
          if (existing.projectRootIdentity.normalizedPath !== probedRoot.normalizedPath) {
            current =
              (await runtime.parts.bots.projectChats.updateVerifiedProjectRoot(
                {
                  appId: params.appId,
                  externalKey: params.externalKey,
                  botId: bot.id,
                  projectId
                },
                params.projectRoot,
                probedRoot,
                params.projectName
              )) ?? existing
          }
        } else {
          throw new ProjectChatScopeError(
            'project_chat_scope_denied',
            `Project root filesystem identity changed for project "${projectId}" (path replaced or moved across volumes). Re-run \`orca bot project ensure --replace\` to bind the new root on a new generation.`
          )
        }
      }
      await ensurePartitionedProjectMemoryFile(
        runtime,
        bot,
        projectId,
        params.projectName ?? current.projectName
      )
      return buildBoundProjectChatResult(runtime, bot, current)
    }
    await ensurePartitionedProjectMemoryFile(
      runtime,
      bot,
      projectId,
      params.projectName ?? existing?.projectName
    )
    const effectiveAgent = params.agent ?? bot.agent
    const effectiveModel =
      params.model ?? (effectiveAgent === 'dsh' ? DSH_DEFAULT_BOT_MODEL : undefined)
    const sessionId = await startBotSession(runtime, bot, {
      actsFor: { actsFor: [...OWNER_ACTS_FOR] },
      userConversationName: buildProjectChatTitle(
        projectId,
        params.projectName ?? existing?.projectName
      ),
      ...(params.agent ? { agent: params.agent } : {}),
      ...(effectiveModel ? { model: effectiveModel } : {})
    })
    const saved = await runtime.parts.bots.projectChats.bindOrReplace({
      appId: params.appId,
      externalKey: params.externalKey,
      botId: bot.id,
      projectId,
      projectRoot: params.projectRoot,
      projectRootIdentity: probedRoot,
      projectName: params.projectName,
      chatId: sessionId,
      sessionId,
      replace: params.replace === true,
      retryRequestId: params.retryRequestId
    })
    console.info(
      `[bots] project chat ${existing ? 'replaced' : 'bound'}: appId=${params.appId} botId=${bot.id} projectId=${projectId} chatId=${saved.chatId} generation=${saved.generation}`
    )
    return buildBoundProjectChatResult(runtime, bot, saved)
  })
}

/** Reads paginated journal history strictly for the fenced dedicated project chat. */
export async function readProjectChat(
  runtime: OrcaRuntimeService,
  params: ReadParams,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatReadResult> {
  const { bot, binding, closed } = await requireFencedProjectChat(runtime, params, {
    requireOpen: false,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  const rootCheck = await verifyStoredProjectRoot(runtime, bot.id, binding)
  const cursor = parseHistoryCursor(params.cursor)
  const direction = normalizeHistoryDirection(params.direction, cursor)
  const host = await requireStructuredHost(runtime)
  const history = await host.history({
    sessionId: binding.sessionId,
    direction,
    ...(cursor ? { cursor } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {})
  })
  const { page } = history
  return {
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    sessionId: binding.sessionId,
    generation: binding.generation,
    closed,
    projectRootVerified: rootCheck.verified,
    projectRootIdentity: rootCheck.identity,
    items: page.items,
    nextCursor: formatHistoryCursor(page.window.nextCursor),
    hasOlder: page.hasOlder,
    hasNewer: page.hasNewer,
    hasMore: direction === 'after' ? page.hasNewer : page.hasOlder
  }
}

/** Sends a user turn into the fenced dedicated project chat shared between Web and Orca desktop. */
export async function sendProjectChat(
  runtime: OrcaRuntimeService,
  params: SendParams,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatSendResult> {
  const { bot, binding } = await requireFencedProjectChat(runtime, params, {
    requireOpen: true,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  const rootCheck = await verifyStoredProjectRoot(runtime, bot.id, binding)
  if (!rootCheck.verified) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      `Project root identity check failed (${rootCheck.identity.status}) for project "${binding.projectId}". Tool-triggering sends are refused until the working root is verified via \`orca bot project ensure --project-root <dir>\`.`
    )
  }
  const delivered = await runtimeBotChats(runtime).sendToSession(
    bot.id,
    binding.sessionId,
    params.text,
    params.clientMessageId ? { messageId: params.clientMessageId } : undefined
  )
  return {
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    sessionId: binding.sessionId,
    generation: binding.generation,
    accepted: true,
    outcome: delivered.outcome,
    fingerprint: delivered.fingerprint
  }
}
