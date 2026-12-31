import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_AGENTS, BotNameSchema } from '../bot-types'
import {
  BOT_PRESET_ID_PATTERN,
  BOT_PRESET_WORKER_ROLE_PATTERN,
  PROJECT_CHAT_ID_HEX_PATTERN,
  SHA256_HEX_PATTERN,
  TRUSTED_APP_EXTERNAL_KEY_PATTERN,
  TRUSTED_APP_ID_PATTERN,
  TRUSTED_APP_MAX_NAMESPACES,
  TRUSTED_APP_MAX_PRESET_IDS,
  TRUSTED_APP_NAMESPACE_PATTERN
} from '../bots/bot-trusted-app'
import { OptionalBoolean } from './rpc-param-primitives'

const TrustedAppIdSchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_ID_PATTERN, 'Invalid trusted app id')
)

const TrustedAppNamespaceSchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_NAMESPACE_PATTERN, 'Invalid trusted app namespace prefix')
)

const TrustedAppExternalKeySchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_EXTERNAL_KEY_PATTERN, 'Invalid external binding key')
)

export const BotTrustedAppRegisterParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    displayName: BotNameSchema,
    allowedNamespaces: z
      .array(TrustedAppNamespaceSchema)
      .min(1)
      .max(TRUSTED_APP_MAX_NAMESPACES)
      .optional(),
    allowedPresetIds: z
      .array(z.string().regex(BOT_PRESET_ID_PATTERN, 'Invalid preset id'))
      .min(1)
      .max(TRUSTED_APP_MAX_PRESET_IDS)
      .optional(),
    defaultAgent: z.enum(BOT_AGENTS).optional(),
    rotateToken: OptionalBoolean
  })
)

export const BotTrustedAppRevokeParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema
  })
)

export const BotTrustedAppRotateTokenParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema
  })
)

export const BotTrustedAppEnsureBotParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    /** App-scoped capability token issued at trust enrollment; optional for built-in local auto-trusted apps. */
    appToken: z.string().min(16).max(512).optional(),
    externalKey: TrustedAppExternalKeySchema,
    projectId: z.string().trim().min(1).max(256).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    name: BotNameSchema.optional(),
    agent: z.enum(BOT_AGENTS).optional(),
    model: z.string().trim().min(1).max(512).optional(),
    /** Local directory containing manifest.json + preset files (SOUL.md, SYSTEM.md, avatar, workers). */
    presetPath: z.string().trim().min(1).max(1024).optional(),
    /** Optional canonical SHA-256 digest expected for the preset bundle. */
    expectedPresetDigest: z.string().regex(SHA256_HEX_PATTERN).optional(),
    /** Ensure the owner's Home Chat exists at rest so Web and Orca share the session immediately. Default true. */
    ensureHomeChat: OptionalBoolean
  })
)

export const BotTrustedAppInspectBindingParams = lazyZodSchema(() =>
  z
    .object({
      appId: TrustedAppIdSchema.optional(),
      externalKey: TrustedAppExternalKeySchema.optional(),
      bot: z.string().trim().min(1).max(256).optional(),
      ensureHomeChat: OptionalBoolean
    })
    .refine(
      (value) => Boolean(value.bot) || (Boolean(value.appId) && Boolean(value.externalKey)),
      'Pass either --bot or both --app and --external-key.'
    )
)

export const BotTrustedAppListBindingsParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema.optional()
  })
)

const ProjectChatIdSchema = lazyZodSchema(() =>
  z.string().regex(PROJECT_CHAT_ID_HEX_PATTERN, 'Project ID must be a 64-character hex string')
)

const ProjectChatTokenSchema = lazyZodSchema(() => z.string().min(16).max(512))

const ProjectChatScopeBaseFields = () => ({
  appId: TrustedAppIdSchema,
  appToken: ProjectChatTokenSchema.optional(),
  externalKey: TrustedAppExternalKeySchema,
  botId: z.string().trim().min(1).max(256).optional(),
  projectId: ProjectChatIdSchema
})

const ProjectChatFencedFields = () => ({
  ...ProjectChatScopeBaseFields(),
  chatId: z.string().trim().min(1).max(256),
  generation: z.number().int().positive()
})

const ProjectChatHistoryDirectionSchema = lazyZodSchema(() =>
  z.enum(['tail', 'before', 'after', 'older', 'newer'])
)

export const BotTrustedAppInspectProjectChatParams = lazyZodSchema(() =>
  z.object(ProjectChatScopeBaseFields())
)

export const BotTrustedAppEnsureProjectChatParams = lazyZodSchema(() =>
  z.object({
    ...ProjectChatScopeBaseFields(),
    projectRoot: z.string().trim().min(1).max(1024).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    agent: z.enum(BOT_AGENTS).optional(),
    model: z.string().trim().min(1).max(512).optional(),
    replace: OptionalBoolean,
    retryRequestId: z.string().trim().min(1).max(128).optional()
  })
)

export const BotTrustedAppReadProjectChatParams = lazyZodSchema(() =>
  z.object({
    ...ProjectChatFencedFields(),
    direction: ProjectChatHistoryDirectionSchema.optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
)

export const BotTrustedAppSendProjectChatParams = lazyZodSchema(() =>
  z.object({
    ...ProjectChatFencedFields(),
    text: z
      .string()
      .min(1)
      .max(256 * 1024),
    clientMessageId: z.string().trim().min(1).max(128).optional()
  })
)

export const BotTrustedAppStartProjectWorkerParams = lazyZodSchema(() =>
  z.object({
    ...ProjectChatFencedFields(),
    spec: z
      .string()
      .min(1)
      .max(256 * 1024),
    role: z.string().regex(BOT_PRESET_WORKER_ROLE_PATTERN, 'Invalid worker role').optional(),
    agent: z.enum(BOT_AGENTS).optional(),
    model: z.string().trim().min(1).max(512).optional(),
    effort: z.string().trim().min(1).max(64).optional(),
    taskTitle: z.string().trim().min(1).max(200).optional(),
    runId: z.string().trim().min(1).max(128).optional(),
    retryRequestId: z.string().trim().min(1).max(128).optional()
  })
)

export const BotTrustedAppReadProjectWorkerParams = lazyZodSchema(() =>
  z.object({
    ...ProjectChatFencedFields(),
    dispatchId: z.string().trim().min(1).max(256),
    direction: ProjectChatHistoryDirectionSchema.optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
)

export const BotTrustedAppStopProjectWorkerParams = lazyZodSchema(() =>
  z
    .object({
      ...ProjectChatFencedFields(),
      target: z.enum(['worker', 'chat']),
      dispatchId: z.string().trim().min(1).max(256).optional(),
      retryRequestId: z.string().trim().min(1).max(128).optional()
    })
    .refine(
      (value) => (value.target === 'worker' ? Boolean(value.dispatchId) : !value.dispatchId),
      'Pass --dispatch when --target worker, and omit --dispatch when --target chat.'
    )
)
