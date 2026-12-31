// CLI handlers for trusted-app dedicated project chat binding, fenced read/send,
// concurrent worker dispatch, and exact target/generation stop.
import { resolve } from 'node:path'
import * as z from 'zod'
import { BOTS_PROJECT_CHAT_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '#shared/bot-types'
import {
  PROJECT_CHAT_ID_HEX_PATTERN,
  type BotProjectChatReadResult,
  type BotProjectChatResult,
  type BotProjectChatSendResult,
  type BotProjectChatStopResult,
  type BotProjectChatWorkerReadResult,
  type BotProjectChatWorkerStartResult
} from '#shared/bots/bot-trusted-app'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { readTrustedAppToken } from './bot-trusted-app-format'

const HostCapabilitiesStatus = z.object({ capabilities: z.array(z.string()).optional() })

function parseOptionalAgent(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function parseProjectId(flags: Map<string, string | boolean>): string {
  const projectId = getRequiredStringFlag(flags, 'project-id').trim()
  if (!PROJECT_CHAT_ID_HEX_PATTERN.test(projectId)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--project-id must be a 64-character hex string.'
    )
  }
  return projectId.toLowerCase()
}

function parseRequiredGeneration(flags: Map<string, string | boolean>): number {
  const generation = getOptionalPositiveIntegerFlag(flags, 'generation')
  if (generation === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing required positive integer --generation <n>.'
    )
  }
  return generation
}

function parseOptionalDirection(
  flags: Map<string, string | boolean>
): 'tail' | 'before' | 'after' | 'older' | 'newer' | undefined {
  const direction = getOptionalStringFlag(flags, 'direction')
  if (direction === undefined) {
    return undefined
  }
  if (
    direction === 'tail' ||
    direction === 'before' ||
    direction === 'after' ||
    direction === 'older' ||
    direction === 'newer'
  ) {
    return direction
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--direction must be one of: tail, before, after, older, newer.'
  )
}

async function readScopeFlags(flags: Map<string, string | boolean>, cwd: string) {
  const appId = getRequiredStringFlag(flags, 'app')
  const externalKey = getRequiredStringFlag(flags, 'external-key')
  const appToken = await readTrustedAppToken(flags, cwd, appId)
  const botId = getOptionalStringFlag(flags, 'bot')
  const projectId = parseProjectId(flags)
  return {
    appId,
    ...(appToken ? { appToken } : {}),
    externalKey,
    ...(botId ? { botId } : {}),
    projectId
  }
}

async function readFencedFlags(flags: Map<string, string | boolean>, cwd: string) {
  const scope = await readScopeFlags(flags, cwd)
  const chatId = getRequiredStringFlag(flags, 'chat')
  const generation = parseRequiredGeneration(flags)
  return { ...scope, chatId, generation }
}

function callWithProjectChatCapability<TResult>(
  client: RuntimeClient,
  method: string,
  params: Record<string, unknown>
) {
  return client.call<TResult>(method, params, {
    requestSelection: {
      paramsForStatus: (raw) => {
        const status = HostCapabilitiesStatus.safeParse(raw)
        if (!status.success) {
          throw new RuntimeClientError(
            'invalid_runtime_response',
            'The Orca host returned an invalid status response.'
          )
        }
        if (!status.data.capabilities?.includes(BOTS_PROJECT_CHAT_RUNTIME_CAPABILITY)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca runtime does not support bots.project-chat.v1 yet. Update Orca and try again.'
          )
        }
        return params
      }
    }
  })
}

function formatProjectChatSummary(value: BotProjectChatResult): string {
  if (!value.bound) {
    return `Project ${value.projectId.slice(0, 12)} is not bound (profile=${value.profileId}).`
  }
  return [
    `Project ${value.projectId.slice(0, 12)}  bot=${value.botId}  chat=${value.chatId}  gen=${value.generation}  closed=${value.closed}`,
    `  Isolation: isolated=${value.isolated}  route=${value.routeIsolated}  memory=${value.memoryIsolated}  root=${value.projectRootIdentity.status}`,
    ...(value.isolationGaps.length > 0 ? [`  Gaps: ${value.isolationGaps.join(', ')}`] : []),
    `  Workers: ${value.workers.length}`
  ].join('\n')
}

export const BOT_PROJECT_CHAT_HANDLERS: Record<string, CommandHandler> = {
  'bot project show': async ({ flags, client, cwd, json }) => {
    const scope = await readScopeFlags(flags, cwd)
    const result = await callWithProjectChatCapability<BotProjectChatResult>(
      client,
      'bots.trustedApps.inspectProjectChat',
      scope
    )
    printResult(result, json, formatProjectChatSummary)
  },

  'bot project ensure': async ({ flags, client, cwd, json }) => {
    const scope = await readScopeFlags(flags, cwd)
    const projectRootArg = getOptionalStringFlag(flags, 'project-root')
    const projectRoot = projectRootArg ? resolve(cwd, projectRootArg) : undefined
    const projectName = getOptionalStringFlag(flags, 'project-name')
    const agent = parseOptionalAgent(getOptionalStringFlag(flags, 'agent'))
    const model = getOptionalStringFlag(flags, 'model')
    const retryRequestId = readRetryRequestFlag(flags)
    const result = await callWithProjectChatCapability<BotProjectChatResult>(
      client,
      'bots.trustedApps.ensureProjectChat',
      {
        ...scope,
        ...(projectRoot ? { projectRoot } : {}),
        ...(projectName ? { projectName } : {}),
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(flags.has('replace') ? { replace: true } : {}),
        ...(retryRequestId ? { retryRequestId } : {})
      }
    )
    printResult(result, json, formatProjectChatSummary)
  },

  'bot project read': async ({ flags, client, cwd, json }) => {
    const fenced = await readFencedFlags(flags, cwd)
    const direction = parseOptionalDirection(flags)
    const cursor = getOptionalStringFlag(flags, 'cursor')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await callWithProjectChatCapability<BotProjectChatReadResult>(
      client,
      'bots.trustedApps.readProjectChat',
      {
        ...fenced,
        ...(direction ? { direction } : {}),
        ...(cursor ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {})
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Read ${value.items.length} item(s) from chat ${value.chatId} (gen ${value.generation}, nextCursor=${value.nextCursor ?? 'none'}, hasMore=${value.hasMore})`
    )
  },

  'bot project send': async ({ flags, client, cwd, json }) => {
    const fenced = await readFencedFlags(flags, cwd)
    const text = await readTextOrFileFlag(flags, cwd, 'text', true)
    if (!text || !text.trim()) {
      throw new RuntimeClientError('invalid_argument', '--text requires non-empty content.')
    }
    const retryRequestId = readRetryRequestFlag(flags)
    const clientMessageId = getOptionalStringFlag(flags, 'client-message-id') ?? retryRequestId
    const result = await callWithProjectChatCapability<BotProjectChatSendResult>(
      client,
      'bots.trustedApps.sendProjectChat',
      {
        ...fenced,
        text,
        ...(clientMessageId ? { clientMessageId } : {})
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Sent message to chat ${value.chatId} (gen ${value.generation}, accepted=${value.accepted})`
    )
  },

  'bot project worker-start': async ({ flags, client, cwd, json }) => {
    const fenced = await readFencedFlags(flags, cwd)
    const spec = await readTextOrFileFlag(flags, cwd, 'spec', true)
    if (!spec || !spec.trim()) {
      throw new RuntimeClientError('invalid_argument', '--spec requires non-empty content.')
    }
    const role = getOptionalStringFlag(flags, 'role')
    const agent = parseOptionalAgent(getOptionalStringFlag(flags, 'agent'))
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const taskTitle = getOptionalStringFlag(flags, 'task-title')
    const runId = getOptionalStringFlag(flags, 'run')
    const retryRequestId = readRetryRequestFlag(flags)
    const result = await callWithProjectChatCapability<BotProjectChatWorkerStartResult>(
      client,
      'bots.trustedApps.startProjectWorker',
      {
        ...fenced,
        spec,
        ...(role ? { role } : {}),
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(taskTitle ? { taskTitle } : {}),
        ...(runId ? { runId } : {}),
        ...(retryRequestId ? { retryRequestId } : {})
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Started worker ${value.dispatchId} (status=${value.status}, role=${value.role ?? 'default'}, agent=${value.agent ?? 'default'}, model=${value.model ?? 'default'})`
    )
  },

  'bot project worker-read': async ({ flags, client, cwd, json }) => {
    const fenced = await readFencedFlags(flags, cwd)
    const dispatchId = getRequiredStringFlag(flags, 'dispatch')
    const direction = parseOptionalDirection(flags)
    const cursor = getOptionalStringFlag(flags, 'cursor')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await callWithProjectChatCapability<BotProjectChatWorkerReadResult>(
      client,
      'bots.trustedApps.readProjectWorker',
      {
        ...fenced,
        dispatchId,
        ...(direction ? { direction } : {}),
        ...(cursor ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {})
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Worker ${value.worker.dispatchId} (${value.worker.status}): ${value.items.length} item(s), transcript=${value.transcript?.path ?? 'none'}`
    )
  },

  'bot project stop': async ({ flags, client, cwd, json }) => {
    const fenced = await readFencedFlags(flags, cwd)
    const target = getRequiredStringFlag(flags, 'target')
    if (target !== 'worker' && target !== 'chat') {
      throw new RuntimeClientError('invalid_argument', '--target must be worker or chat.')
    }
    const dispatchId = getOptionalStringFlag(flags, 'dispatch')
    if (target === 'worker' && !dispatchId) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --dispatch <dispatch-id> when --target worker. Missing dispatch never falls back to cancelling the whole chat.'
      )
    }
    if (target === 'chat' && dispatchId) {
      throw new RuntimeClientError('invalid_argument', 'Omit --dispatch when --target chat.')
    }
    const retryRequestId = readRetryRequestFlag(flags)
    const result = await callWithProjectChatCapability<BotProjectChatStopResult>(
      client,
      'bots.trustedApps.stopProjectWorker',
      {
        ...fenced,
        target,
        ...(dispatchId ? { dispatchId } : {}),
        ...(retryRequestId ? { retryRequestId } : {})
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Stop ${value.target}${value.dispatchId ? ` ${value.dispatchId}` : ''}: state=${value.state} confirmed=${value.confirmed} unknown=${value.unknown}`
    )
  }
}
