// Scoped concurrent worker dispatch, transcript/history read, and exact target/generation stop
// for trusted-app dedicated project chats.
import { join } from 'node:path'
import type { z } from 'zod'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '#shared/bot-types'
import type {
  BotProjectChatStopResult,
  BotProjectChatWorkerReadResult,
  BotProjectChatWorkerStartResult
} from '#shared/bots/bot-trusted-app'
import type {
  BotTrustedAppReadProjectWorkerParams,
  BotTrustedAppStartProjectWorkerParams,
  BotTrustedAppStopProjectWorkerParams
} from '#shared/rpc-contract/bots-trusted-app-params'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationSessionCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { startWorker } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { stopWorkerAndHelpers } from '../runtime/rpc/methods/orchestration/worker/worker-stop'
import { readWorkerTranscript } from '../runtime/rpc/methods/orchestration/worker/worker-transcript'
import {
  formatHistoryCursor,
  listProjectChatWorkers,
  normalizeHistoryDirection,
  parseHistoryCursor,
  requireFencedProjectChat
} from './bot-project-chat-ops'
import {
  activeProfileId,
  resolveBotHomeDir,
  verifyStoredProjectRoot
} from './bot-project-chat-root'
import { ProjectChatScopeError, type StoredProjectChatBinding } from './bot-project-chat-store'
import { requireStructuredHost } from './chats/bot-chat-session'
import { localBotHomeFilesystem } from './workspaces/bot-home'

type WorkerStartParams = z.infer<typeof BotTrustedAppStartProjectWorkerParams>
type WorkerReadParams = z.infer<typeof BotTrustedAppReadProjectWorkerParams>
type StopParams = z.infer<typeof BotTrustedAppStopProjectWorkerParams>

async function buildScopedProjectWorkerSpec(
  runtime: OrcaRuntimeService,
  bot: Bot,
  binding: StoredProjectChatBinding,
  verifiedRootPath: string,
  params: WorkerStartParams
): Promise<string> {
  let roleTemplate: string | null = null
  if (params.role) {
    const receipt = await runtime.parts.bots.records.trustedApp.readPresetReceipt(bot)
    const configuredRoles = receipt ? Object.keys(receipt.workers) : []
    if (configuredRoles.length > 0 && !Object.hasOwn(receipt!.workers, params.role)) {
      throw new InvalidArgumentError(
        `Unknown worker role "${params.role}". Available preset roles: ${configuredRoles.sort().join(', ')}.`
      )
    }
    const roleEntry = receipt?.workers[params.role]
    if (roleEntry) {
      const templatePath = join(resolveBotHomeDir(runtime, bot), ...roleEntry.file.split('/'))
      roleTemplate = await localBotHomeFilesystem.readText(templatePath)
    }
  }
  const scopeHeader = [
    '[Project Worker Scope]',
    `- Project ID: ${binding.projectId}${binding.projectName ? ` (${binding.projectName})` : ''}`,
    `- Project Root (verified): ${verifiedRootPath}`,
    `- Project Chat: ${binding.chatId} (generation ${binding.generation})`,
    ...(params.role ? [`- Role: ${params.role}`] : []),
    `- Memory Boundary: projects/${binding.projectId}/MEMORY.md (do not read or write root MEMORY.md or other projects)`
  ].join('\n')
  return [
    scopeHeader,
    ...(roleTemplate?.trim() ? [`[Role Template: ${params.role}]\n${roleTemplate.trim()}`] : []),
    params.spec
  ].join('\n\n')
}

/** Dispatches a concurrent native worker bound to this project chat session and generation. */
export async function startProjectWorker(
  runtime: OrcaRuntimeService,
  params: WorkerStartParams,
  ctx: Pick<
    RpcContext,
    'runtime' | 'orchestrationMutation' | 'callerScope' | 'orchestrationCompatibilityEvidence'
  >,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatWorkerStartResult> {
  const { bot, binding } = await requireFencedProjectChat(runtime, params, {
    requireOpen: true,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  const rootCheck = await verifyStoredProjectRoot(runtime, bot.id, binding)
  if (!rootCheck.verified || !rootCheck.verifiedRootPath) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      `Project root identity check failed (${rootCheck.identity.status}) for project "${binding.projectId}". Worker dispatch is refused until the working root is verified via \`orca bot project ensure --project-root <dir>\`.`
    )
  }
  if (params.retryRequestId) {
    const existingDispatchId = binding.retryDispatches[params.retryRequestId]
    if (existingDispatchId) {
      const workers = await listProjectChatWorkers(runtime, bot, binding)
      const existingWorker = workers.find((entry) => entry.dispatchId === existingDispatchId)
      if (existingWorker) {
        return {
          profileId: activeProfileId(runtime),
          botId: bot.id,
          projectId: binding.projectId,
          chatId: binding.chatId,
          generation: binding.generation,
          dispatchId: existingWorker.dispatchId,
          taskId: existingWorker.taskId,
          runId: existingWorker.runId,
          workerSessionId: existingWorker.workerSessionId,
          role: existingWorker.role ?? params.role ?? null,
          agent: existingWorker.agent ?? params.agent ?? bot.agent,
          model: params.model ?? null,
          effort: params.effort ?? null,
          host: existingWorker.host,
          status: existingWorker.status
        }
      }
    }
  }
  if (!isOrcaSessionId(binding.sessionId)) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      `Project chat session "${binding.sessionId}" is not a valid Orca session identity.`
    )
  }
  const address = formatOrcaSessionAddress(binding.sessionId)
  const orchestrationCaller: OrchestrationSessionCaller = Object.freeze({
    address,
    terminalHandle: null,
    paneKey: chatPaneKey(binding.sessionId),
    orcaSessionId: binding.sessionId,
    sessionId: binding.sessionId,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
  })
  const scopedSpec = await buildScopedProjectWorkerSpec(
    runtime,
    bot,
    binding,
    rootCheck.verifiedRootPath,
    params
  )
  const effectiveAgent = params.agent ?? bot.agent
  const receipt = await startWorker(
    {
      from: address,
      spec: scopedSpec,
      worktree: 'current',
      agent: effectiveAgent,
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
      ...(params.taskTitle ? { taskTitle: params.taskTitle } : {}),
      ...(params.runId ? { run: params.runId } : {})
    },
    { ...ctx, orchestrationCaller }
  )
  if (params.role || params.retryRequestId) {
    await runtime.parts.bots.projectChats.recordWorkerLaunch(
      {
        appId: params.appId,
        externalKey: params.externalKey,
        botId: bot.id,
        projectId: binding.projectId
      },
      receipt.dispatchId,
      { role: params.role, retryRequestId: params.retryRequestId }
    )
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatchRow = db.dispatches.getDispatchContextById(receipt.dispatchId)
  return {
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    generation: binding.generation,
    dispatchId: receipt.dispatchId,
    taskId: receipt.taskId ?? dispatchRow?.task_id ?? null,
    runId: receipt.run?.id ?? receipt.runId ?? dispatchRow?.run_id ?? null,
    workerSessionId: dispatchRow?.assignee_orca_session_id ?? null,
    role: params.role ?? null,
    agent: receipt.launch?.effective?.agent ?? effectiveAgent,
    model: receipt.launch?.effective?.model ?? params.model ?? null,
    effort: receipt.launch?.effective?.effort ?? params.effort ?? null,
    host: receipt.server?.environmentId ?? 'local',
    status: receipt.state
  }
}

/** Reads scoped worker metadata, transcript pointer, and structured history for a dispatch under this project chat. */
export async function readProjectWorker(
  runtime: OrcaRuntimeService,
  params: WorkerReadParams,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatWorkerReadResult> {
  const { bot, binding } = await requireFencedProjectChat(runtime, params, {
    requireOpen: false,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  const workers = await listProjectChatWorkers(runtime, bot, binding)
  const worker = workers.find((entry) => entry.dispatchId === params.dispatchId)
  if (!worker) {
    throw new ProjectChatScopeError(
      'project_chat_scope_denied',
      `Worker dispatch "${params.dispatchId}" does not belong to project "${binding.projectId}" chat "${binding.chatId}".`
    )
  }
  const transcript = readWorkerTranscript(
    runtime.parts.orchestration.getOrchestrationDb(),
    params.dispatchId
  )
  const cursor = parseHistoryCursor(params.cursor)
  const direction = normalizeHistoryDirection(params.direction, cursor)
  let items: unknown[] = []
  let nextCursor: string | null = null
  let hasOlder = false
  let hasNewer = false
  if (worker.workerSessionId) {
    try {
      const host = await requireStructuredHost(runtime)
      const history = await host.history({
        sessionId: worker.workerSessionId,
        direction,
        ...(cursor ? { cursor } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {})
      })
      items = history.page.items
      nextCursor = formatHistoryCursor(history.page.window.nextCursor)
      hasOlder = history.page.hasOlder
      hasNewer = history.page.hasNewer
    } catch {
      // Terminal-only or archived worker without a structured journal still returns worker metadata and transcript pointer.
    }
  }
  return {
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    generation: binding.generation,
    worker,
    transcript,
    items,
    nextCursor,
    hasOlder,
    hasNewer,
    hasMore: direction === 'after' ? hasNewer : hasOlder
  }
}

/** Stops strictly one project-owned worker dispatch or cancels only the project chat's active turn. */
export async function stopProjectWorker(
  runtime: OrcaRuntimeService,
  params: StopParams,
  ctx: Pick<RpcContext, 'orchestrationMutation'>,
  options?: { allowBuiltinZeroClick?: boolean }
): Promise<BotProjectChatStopResult> {
  const { bot, binding } = await requireFencedProjectChat(runtime, params, {
    requireOpen: false,
    allowBuiltinZeroClick: options?.allowBuiltinZeroClick
  })
  if (params.target === 'worker') {
    if (!params.dispatchId) {
      throw new InvalidArgumentError(
        'Pass --dispatch <dispatch-id> when --target worker. Missing dispatch never falls back to cancelling the whole chat.'
      )
    }
    const workers = await listProjectChatWorkers(runtime, bot, binding)
    const targetWorker = workers.find((entry) => entry.dispatchId === params.dispatchId)
    if (!targetWorker) {
      throw new ProjectChatScopeError(
        'project_chat_scope_denied',
        `Worker dispatch "${params.dispatchId}" does not belong to project "${binding.projectId}" chat "${binding.chatId}".`
      )
    }
    const receipt = await stopWorkerAndHelpers(
      runtime,
      params.dispatchId,
      ctx.orchestrationMutation
    )
    const unconfirmedHelpers =
      receipt.helpers?.filter((helper) => helper.outcome === 'unconfirmed') ?? []
    const workerStopped = receipt.state === 'stopped' || receipt.alreadySettled === true
    const confirmed = workerStopped && !receipt.helperStopError && unconfirmedHelpers.length === 0
    const reason =
      receipt.reason ??
      receipt.helperStopError ??
      receipt.lastError ??
      (unconfirmedHelpers.length > 0
        ? `Unconfirmed helper stops: ${unconfirmedHelpers.map((helper) => helper.dispatchId).join(', ')}`
        : undefined)
    return {
      profileId: activeProfileId(runtime),
      botId: bot.id,
      projectId: binding.projectId,
      chatId: binding.chatId,
      sessionId: binding.sessionId,
      generation: binding.generation,
      target: 'worker',
      dispatchId: params.dispatchId,
      state: receipt.state,
      confirmed,
      unknown: !confirmed,
      alreadySettled: receipt.alreadySettled,
      processAction: receipt.processAction,
      ...(reason ? { reason } : {})
    }
  }
  if (params.dispatchId) {
    throw new InvalidArgumentError('Omit --dispatch when --target chat.')
  }
  const host = await requireStructuredHost(runtime)
  const record = host.deps.store.getRecord(binding.sessionId)
  if (!record) {
    return {
      profileId: activeProfileId(runtime),
      botId: bot.id,
      projectId: binding.projectId,
      chatId: binding.chatId,
      sessionId: binding.sessionId,
      generation: binding.generation,
      target: 'chat',
      dispatchId: null,
      state: 'idle',
      confirmed: true,
      unknown: false,
      alreadySettled: true,
      processAction: 'none'
    }
  }
  const cancelled = await host.mutations.cancel(
    { callerKey: `bot-project-chat:${bot.id}` },
    {
      envelope: {
        sessionId: binding.sessionId,
        clientOperationId: params.retryRequestId ?? mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: record.lease.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId: binding.sessionId,
          fields: {}
        })
      }
    },
    { sparesListedTasks: true }
  )
  if (cancelled.ok) {
    const activeTurnCancelled = cancelled.value.cancelled
    return {
      profileId: activeProfileId(runtime),
      botId: bot.id,
      projectId: binding.projectId,
      chatId: binding.chatId,
      sessionId: binding.sessionId,
      generation: binding.generation,
      target: 'chat',
      dispatchId: null,
      state: activeTurnCancelled ? 'cancelled' : 'idle',
      confirmed: true,
      unknown: false,
      alreadySettled: !activeTurnCancelled,
      processAction: activeTurnCancelled ? 'turn_cancelled' : 'none'
    }
  }
  const reason = cancelled.refusal.message ?? cancelled.refusal.code
  return {
    profileId: activeProfileId(runtime),
    botId: bot.id,
    projectId: binding.projectId,
    chatId: binding.chatId,
    sessionId: binding.sessionId,
    generation: binding.generation,
    target: 'chat',
    dispatchId: null,
    state: 'unknown',
    confirmed: false,
    unknown: true,
    alreadySettled: false,
    processAction: 'refused',
    ...(reason ? { reason } : {})
  }
}
