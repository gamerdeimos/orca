// Per-profile dedicated non-Home project chat binding store for trusted local apps.
// Tracks monotonic generation numbers and retired generations without deleting or overwriting old chats.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import {
  BOT_PRESET_WORKER_ROLE_PATTERN,
  normalizeProjectChatId,
  PROJECT_CHAT_ID_HEX_PATTERN,
  SHA256_HEX_PATTERN,
  TRUSTED_APP_EXTERNAL_KEY_PATTERN,
  TRUSTED_APP_ID_PATTERN
} from '#shared/bots/bot-trusted-app'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

export const BOT_PROJECT_CHATS_SCHEMA_VERSION = 1

export function botProjectChatsFile(profileDir: string): string {
  return join(profileDir, 'bot-project-chats.json')
}

export function projectChatBindingKey(input: {
  appId: string
  externalKey: string
  botId: string
  projectId: string
}): string {
  return `${input.appId}\0${input.externalKey}\0${input.botId}\0${normalizeProjectChatId(input.projectId)}`
}

const RetiredProjectChatGenerationSchema = lazyZodSchema(() =>
  z.object({
    generation: z.number().int().positive(),
    chatId: z.string().min(1).max(256),
    sessionId: z.string().min(1).max(256),
    retiredAt: z.number().int().nonnegative()
  })
)

const StoredProjectRootIdentitySchema = lazyZodSchema(() =>
  z.object({
    normalizedPath: z.string().min(1).max(1024),
    pathSha256: z.string().regex(SHA256_HEX_PATTERN),
    dev: z.string().min(1).max(64),
    ino: z.string().min(1).max(64),
    birthtimeMs: z.number().nonnegative(),
    verifiedAt: z.number().int().nonnegative()
  })
)

export type StoredProjectRootIdentity = z.infer<typeof StoredProjectRootIdentitySchema>

const StoredProjectChatBindingSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string().regex(TRUSTED_APP_ID_PATTERN),
    externalKey: z.string().regex(TRUSTED_APP_EXTERNAL_KEY_PATTERN),
    botId: z.string().min(1).max(256),
    projectId: z.string().regex(PROJECT_CHAT_ID_HEX_PATTERN),
    projectRoot: z.string().min(1).max(1024).optional(),
    projectRootIdentity: StoredProjectRootIdentitySchema.optional(),
    projectName: z.string().min(1).max(200).optional(),
    chatId: z.string().min(1).max(256),
    sessionId: z.string().min(1).max(256),
    generation: z.number().int().positive(),
    retiredGenerations: z.array(RetiredProjectChatGenerationSchema).default([]),
    workerRoles: z
      .record(z.string().min(1).max(256), z.string().regex(BOT_PRESET_WORKER_ROLE_PATTERN))
      .default({}),
    retryDispatches: z.record(z.string().min(1).max(128), z.string().min(1).max(256)).default({}),
    lastReplaceRetryRequestId: z.string().min(1).max(128).optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative()
  })
)

const StoredProjectChatsFileSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(BOT_PROJECT_CHATS_SCHEMA_VERSION),
    bindings: z.record(z.string(), StoredProjectChatBindingSchema)
  })
)

export type StoredProjectChatBinding = z.infer<typeof StoredProjectChatBindingSchema>
type StoredProjectChatsFile = z.infer<typeof StoredProjectChatsFileSchema>

export type ProjectChatErrorCode =
  | 'project_chat_not_bound'
  | 'project_chat_generation_stale'
  | 'project_chat_scope_denied'
  | 'project_chat_closed'
  | 'project_chat_not_isolated'

export class ProjectChatScopeError extends Error {
  constructor(
    readonly code: ProjectChatErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'ProjectChatScopeError'
  }
}

function getOwnBinding(
  bindings: Readonly<Record<string, StoredProjectChatBinding>>,
  key: string
): StoredProjectChatBinding | undefined {
  return Object.hasOwn(bindings, key) ? bindings[key] : undefined
}

export class BotProjectChatStore {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: () => string) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => undefined)
    return next
  }

  private async readState(): Promise<StoredProjectChatsFile> {
    const path = this.filePath()
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) {
        return { schemaVersion: BOT_PROJECT_CHATS_SCHEMA_VERSION, bindings: {} }
      }
      throw error
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      throw new Error('project_chats_store_corrupt')
    }
    const parsed = StoredProjectChatsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new Error('project_chats_store_corrupt')
    }
    return parsed.data
  }

  private async writeState(state: StoredProjectChatsFile): Promise<void> {
    const path = this.filePath()
    const payload = `${JSON.stringify(state, null, 2)}\n`
    await writeSecureFileAsync(path, payload, { durable: 'compatible' })
  }

  async get(input: {
    appId: string
    externalKey: string
    botId: string
    projectId: string
  }): Promise<StoredProjectChatBinding | null> {
    const state = await this.readState()
    return getOwnBinding(state.bindings, projectChatBindingKey(input)) ?? null
  }

  async listByBot(botId: string): Promise<StoredProjectChatBinding[]> {
    const state = await this.readState()
    return Object.values(state.bindings).filter((entry) => entry.botId === botId)
  }

  /** Finds active project chat metadata by sessionId or chatId for preamble memory partitioning. */
  async findBySessionId(sessionId: string): Promise<StoredProjectChatBinding | null> {
    const state = await this.readState()
    for (const entry of Object.values(state.bindings)) {
      if (entry.chatId === sessionId || entry.sessionId === sessionId) {
        return entry
      }
    }
    return null
  }

  async hasOtherProjectUsingChat(
    botId: string,
    chatId: string,
    excludeProjectId: string
  ): Promise<boolean> {
    const normalized = normalizeProjectChatId(excludeProjectId)
    const state = await this.readState()
    return Object.values(state.bindings).some(
      (entry) =>
        entry.botId === botId &&
        entry.projectId !== normalized &&
        (entry.chatId === chatId ||
          entry.sessionId === chatId ||
          entry.retiredGenerations.some(
            (retired) => retired.chatId === chatId || retired.sessionId === chatId
          ))
    )
  }

  /** Returns another project binding that claims the same normalized path or filesystem (dev, ino). */
  async findConflictingProjectRoot(
    botId: string,
    excludeProjectId: string,
    identity: Pick<StoredProjectRootIdentity, 'normalizedPath' | 'dev' | 'ino'>
  ): Promise<StoredProjectChatBinding | null> {
    const normalized = normalizeProjectChatId(excludeProjectId)
    const state = await this.readState()
    for (const entry of Object.values(state.bindings)) {
      if (entry.botId !== botId || entry.projectId === normalized) {
        continue
      }
      const other = entry.projectRootIdentity
      if (!other) {
        continue
      }
      if (
        other.normalizedPath === identity.normalizedPath ||
        (other.dev === identity.dev && other.ino === identity.ino)
      ) {
        return entry
      }
    }
    return null
  }

  /** Persists a newly bound or replaced project chat; archives prior generation without deleting history. */
  bindOrReplace(input: {
    appId: string
    externalKey: string
    botId: string
    projectId: string
    projectRoot?: string
    projectRootIdentity?: StoredProjectRootIdentity
    projectName?: string
    chatId: string
    sessionId: string
    replace?: boolean
    retryRequestId?: string
  }): Promise<StoredProjectChatBinding> {
    return this.serialize(async () => {
      const state = await this.readState()
      const projectId = normalizeProjectChatId(input.projectId)
      const key = projectChatBindingKey({ ...input, projectId })
      const existing = getOwnBinding(state.bindings, key)
      const now = Date.now()
      if (
        existing &&
        (input.replace !== true ||
          (input.retryRequestId !== undefined &&
            existing.lastReplaceRetryRequestId === input.retryRequestId))
      ) {
        return existing
      }
      const retiredGenerations = existing
        ? [
            ...existing.retiredGenerations,
            {
              generation: existing.generation,
              chatId: existing.chatId,
              sessionId: existing.sessionId,
              retiredAt: now
            }
          ]
        : []
      const next = StoredProjectChatBindingSchema.parse({
        appId: input.appId,
        externalKey: input.externalKey,
        botId: input.botId,
        projectId,
        ...((
          input.replace === true ? input.projectRoot : (input.projectRoot ?? existing?.projectRoot)
        )
          ? {
              projectRoot:
                input.replace === true
                  ? input.projectRoot
                  : (input.projectRoot ?? existing?.projectRoot)
            }
          : {}),
        ...((
          input.replace === true
            ? input.projectRootIdentity
            : (input.projectRootIdentity ?? existing?.projectRootIdentity)
        )
          ? {
              projectRootIdentity:
                input.replace === true
                  ? input.projectRootIdentity
                  : (input.projectRootIdentity ?? existing?.projectRootIdentity)
            }
          : {}),
        ...((input.projectName ?? existing?.projectName)
          ? { projectName: input.projectName ?? existing?.projectName }
          : {}),
        chatId: input.chatId,
        sessionId: input.sessionId,
        generation: existing ? existing.generation + 1 : 1,
        retiredGenerations,
        workerRoles: existing?.workerRoles ?? {},
        retryDispatches: existing?.retryDispatches ?? {},
        ...(input.replace === true && input.retryRequestId
          ? { lastReplaceRetryRequestId: input.retryRequestId }
          : existing?.lastReplaceRetryRequestId
            ? { lastReplaceRetryRequestId: existing.lastReplaceRetryRequestId }
            : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      })
      state.bindings[key] = next
      await this.writeState(state)
      return next
    })
  }

  /** Updates pinned project root path after proving the same directory (matching dev+ino) was renamed or pinned for the first time. */
  updateVerifiedProjectRoot(
    input: { appId: string; externalKey: string; botId: string; projectId: string },
    projectRoot: string,
    projectRootIdentity: StoredProjectRootIdentity,
    projectName?: string
  ): Promise<StoredProjectChatBinding | null> {
    return this.serialize(async () => {
      const state = await this.readState()
      const key = projectChatBindingKey(input)
      const existing = getOwnBinding(state.bindings, key)
      if (!existing) {
        return null
      }
      const next = StoredProjectChatBindingSchema.parse({
        ...existing,
        projectRoot,
        projectRootIdentity,
        ...((projectName ?? existing.projectName)
          ? { projectName: projectName ?? existing.projectName }
          : {}),
        updatedAt: Date.now()
      })
      state.bindings[key] = next
      await this.writeState(state)
      return next
    })
  }

  /** Records optional role and retry-request idempotency metadata for a worker started under this project chat. */
  recordWorkerLaunch(
    input: { appId: string; externalKey: string; botId: string; projectId: string },
    dispatchId: string,
    meta: { role?: string; retryRequestId?: string }
  ): Promise<void> {
    return this.serialize(async () => {
      const state = await this.readState()
      const key = projectChatBindingKey(input)
      const existing = getOwnBinding(state.bindings, key)
      if (!existing) {
        return
      }
      const nextRoles = meta.role
        ? { ...existing.workerRoles, [dispatchId]: meta.role }
        : existing.workerRoles
      const nextRetries = { ...existing.retryDispatches }
      if (meta.retryRequestId) {
        nextRetries[meta.retryRequestId] = dispatchId
        const keys = Object.keys(nextRetries)
        if (keys.length > 64) {
          for (const oldKey of keys.slice(0, -64)) {
            delete nextRetries[oldKey]
          }
        }
      }
      state.bindings[key] = StoredProjectChatBindingSchema.parse({
        ...existing,
        workerRoles: nextRoles,
        retryDispatches: nextRetries,
        updatedAt: Date.now()
      })
      await this.writeState(state)
    })
  }
}
