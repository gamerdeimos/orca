// Trusted local app registration and unattended per-project bot ensure RPC methods.
// Preserves Orca's security baseline: ordinary callers and in-chat agents still go through
// `bots.createOffer`; only explicitly enrolled trusted apps with valid capability tokens
// may call `bots.trustedApps.ensureBot` within their approved namespace and preset scope.
import {
  BUILTIN_TIMELINE_DIRECTOR_APP_ID,
  normalizeTrustedAppNamespaces,
  normalizeTrustedAppPresetIds,
  type BotBindingInspectResult,
  type BotTrustedEnsureResult
} from '#shared/bots/bot-trusted-app'
import {
  BotTrustedAppEnsureBotParams,
  BotTrustedAppEnsureProjectChatParams,
  BotTrustedAppInspectBindingParams,
  BotTrustedAppInspectProjectChatParams,
  BotTrustedAppListBindingsParams,
  BotTrustedAppReadProjectChatParams,
  BotTrustedAppReadProjectWorkerParams,
  BotTrustedAppRegisterParams,
  BotTrustedAppRevokeParams,
  BotTrustedAppRotateTokenParams,
  BotTrustedAppSendProjectChatParams,
  BotTrustedAppStartProjectWorkerParams,
  BotTrustedAppStopProjectWorkerParams
} from '#shared/rpc-contract/bots-trusted-app-params'
import { buildBotSessionMapping, toBotTrustedSummary } from '../../../bots/bot-binding-mapping'
import { loadAndValidateBotPresetBundle } from '../../../bots/bot-preset-bundle'
import {
  ensureProjectChat,
  inspectProjectChat,
  readProjectChat,
  sendProjectChat
} from '../../../bots/bot-project-chat-ops'
import {
  readProjectWorker,
  startProjectWorker,
  stopProjectWorker
} from '../../../bots/bot-project-chat-workers'
import { findBotByExternalBinding } from '../../../bots/bot-trusted-app-ensure'
import { buildBuiltinTimelineDirectorPreset } from '../../../bots/bot-trusted-app-builtin'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'

class TrustedAppAgentCallerError extends Error {
  readonly code = 'trusted_app_agent_caller_forbidden' as const
  constructor(message: string) {
    super(message)
    this.name = 'TrustedAppAgentCallerError'
  }
}

/** Enforces transport-verified local desktop owner provenance; CLI sockets, agents, and plugins cannot manage grants. */
function assertDesktopOwnerCaller(context: RpcContext, action: string): void {
  if (context.caller?.kind !== 'desktop' || context.plugin !== undefined) {
    throw new TrustedAppAgentCallerError(
      `Only the local Orca desktop owner can ${action} trusted apps. Agents, CLI callers, and plugins cannot manage trusted-app grants.`
    )
  }
}

/** Local non-plugin desktop or CLI callers may use zero-click auto-trust for built-in local apps. */
function isLocalZeroClickTrustedCaller(context: RpcContext): boolean {
  return (
    (context.caller?.kind === 'desktop' || context.caller?.kind === 'local-cli') &&
    context.plugin === undefined
  )
}

export const BOT_TRUSTED_APP_METHODS = [
  defineMethod({
    name: 'bots.trustedApps.register',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRegisterParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'register')
      const allowedNamespaces = normalizeTrustedAppNamespaces(
        params.appId,
        params.allowedNamespaces
      )
      const allowedPresetIds = normalizeTrustedAppPresetIds(params.allowedPresetIds)
      const result = await context.runtime.parts.bots.trustedApps.register({
        appId: params.appId,
        displayName: params.displayName,
        allowedNamespaces,
        allowedPresetIds,
        defaultAgent: params.defaultAgent,
        rotateToken: params.rotateToken
      })
      console.info(
        `[bots] trusted app ${result.status}: appId=${result.app.appId} namespaces=${result.app.allowedNamespaces.join(',')}`
      )
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => ({
      apps: await runtime.parts.bots.trustedApps.list()
    })
  }),
  defineMethod({
    name: 'bots.trustedApps.revoke',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRevokeParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'revoke')
      const result = await context.runtime.parts.bots.trustedApps.revoke(params.appId)
      if (result.revoked) {
        console.info(`[bots] trusted app revoked: appId=${params.appId}`)
      }
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.rotateToken',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRotateTokenParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'rotate tokens for')
      const result = await context.runtime.parts.bots.trustedApps.rotateToken(params.appId)
      console.info(`[bots] trusted app token rotated: appId=${params.appId}`)
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.ensureBot',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppEnsureBotParams,
    handler: async (params, context): Promise<BotTrustedEnsureResult> => {
      const { runtime } = context
      const allowBuiltinZeroClick = isLocalZeroClickTrustedCaller(context)
      runtime.parts.bots.records.assertEnabled()
      // Authenticate app token (or local built-in zero-click trust) and namespace scope before reading external paths.
      await runtime.parts.bots.trustedApps.authenticate({
        appId: params.appId,
        appToken: params.appToken,
        externalKey: params.externalKey,
        allowBuiltinZeroClick
      })
      // Validate preset bundle before creating or touching any bot so damaged presets fail cleanly.
      const preset = params.presetPath
        ? await loadAndValidateBotPresetBundle(params.presetPath, {
            expectedDigest: params.expectedPresetDigest
          })
        : params.appId === BUILTIN_TIMELINE_DIRECTOR_APP_ID
          ? buildBuiltinTimelineDirectorPreset()
          : null
      const trustedApp = await runtime.parts.bots.trustedApps.verify({
        appId: params.appId,
        appToken: params.appToken,
        externalKey: params.externalKey,
        presetId: preset?.manifest.presetId,
        allowBuiltinZeroClick
      })
      const ensured = await runtime.parts.bots.records.trustedApp.ensure({
        appId: trustedApp.appId,
        externalKey: params.externalKey,
        projectId: params.projectId,
        projectName: params.projectName,
        name: params.name,
        agent: params.agent ?? trustedApp.defaultAgent,
        model: params.model,
        preset
      })
      const { bot, sessionMapping } = await buildBotSessionMapping(runtime, ensured.bot, {
        ensureHomeChat: params.ensureHomeChat !== false
      })
      if (ensured.created) {
        console.info(
          `[bots] trusted app created bound bot: appId=${trustedApp.appId} externalKey=${params.externalKey} botId=${bot.id}`
        )
      }
      return {
        created: ensured.created,
        bound: true,
        binding: bot.externalBinding!,
        bot: toBotTrustedSummary(bot),
        sessionMapping,
        loaded: ensured.loaded
      }
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.inspectBinding',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppInspectBindingParams,
    handler: async (params, { runtime }): Promise<BotBindingInspectResult> => {
      const bots = runtime.parts.bots.records.list()
      let target
      if (params.bot) {
        const key = params.bot.toLowerCase()
        target =
          bots.find((entry) => entry.id === params.bot) ??
          bots.find((entry) => entry.name.toLowerCase() === key)
      } else if (params.appId && params.externalKey) {
        target = findBotByExternalBinding(bots, params.appId, params.externalKey)
      } else {
        throw new InvalidArgumentError('Pass either --bot or both --app and --external-key.')
      }
      if (!target) {
        return {
          bound: false,
          binding: null,
          bot: null,
          sessionMapping: null,
          loaded: null
        }
      }
      const { bot, sessionMapping } = await buildBotSessionMapping(runtime, target, {
        ensureHomeChat: params.ensureHomeChat === true
      })
      const loaded = await runtime.parts.bots.records.trustedApp.readPresetReceipt(bot)
      return {
        bound: true,
        binding: bot.externalBinding ?? null,
        bot: toBotTrustedSummary(bot),
        sessionMapping,
        loaded
      }
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.listBindings',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppListBindingsParams,
    handler: async (params, { runtime }) => {
      const bots = runtime.parts.bots.records
        .list()
        .filter(
          (entry) =>
            entry.externalBinding !== undefined &&
            (!params.appId || entry.externalBinding.appId === params.appId)
        )
      return {
        bindings: bots.map((bot) => ({
          binding: bot.externalBinding!,
          bot: toBotTrustedSummary(bot)
        }))
      }
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.inspectProjectChat',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppInspectProjectChatParams,
    handler: (params, ctx) =>
      inspectProjectChat(ctx.runtime, params, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.ensureProjectChat',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppEnsureProjectChatParams,
    handler: (params, ctx) =>
      ensureProjectChat(ctx.runtime, params, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.readProjectChat',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppReadProjectChatParams,
    handler: (params, ctx) =>
      readProjectChat(ctx.runtime, params, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.sendProjectChat',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppSendProjectChatParams,
    handler: (params, ctx) =>
      sendProjectChat(ctx.runtime, params, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.startProjectWorker',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppStartProjectWorkerParams,
    handler: (params, ctx) =>
      startProjectWorker(ctx.runtime, params, ctx, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.readProjectWorker',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppReadProjectWorkerParams,
    handler: (params, ctx) =>
      readProjectWorker(ctx.runtime, params, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  }),
  defineMethod({
    name: 'bots.trustedApps.stopProjectWorker',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppStopProjectWorkerParams,
    handler: (params, ctx) =>
      stopProjectWorker(ctx.runtime, params, ctx, {
        allowBuiltinZeroClick: isLocalZeroClickTrustedCaller(ctx)
      })
  })
] as const
