// Desktop-owner RPC client and input validation for Settings -> Bots -> Trusted local apps.
import type { BotAgent } from '#shared/bot-types'
import {
  BOT_PRESET_ID_PATTERN,
  TRUSTED_APP_ID_PATTERN,
  TRUSTED_APP_MAX_NAMESPACES,
  TRUSTED_APP_MAX_PRESET_IDS,
  TRUSTED_APP_NAMESPACE_PATTERN,
  type TrustedBotAppSummary
} from '#shared/bots/bot-trusted-app'
import { ownBotHost } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export type RegisterTrustedLocalAppInput = {
  appId: string
  displayName: string
  allowedNamespaces?: string[]
  allowedPresetIds?: string[]
  defaultAgent?: BotAgent
  rotateToken?: boolean
}

export type RegisterTrustedLocalAppResult = {
  status: 'registered' | 'updated'
  app: TrustedBotAppSummary
  appToken?: string
}

export type RotateTrustedLocalAppTokenResult = {
  app: TrustedBotAppSummary
  appToken: string
}

export function parseCommaSeparatedList(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,\n]+/)
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  ]
}

export type TrustedLocalAppFormDraft = {
  appId: string
  displayName: string
  allowedNamespacesRaw: string
  allowedPresetIdsRaw: string
  defaultAgent: BotAgent | ''
}

export type TrustedLocalAppFormValidation =
  | { ok: true; input: RegisterTrustedLocalAppInput }
  | {
      ok: false
      field: 'appId' | 'displayName' | 'allowedNamespaces' | 'allowedPresetIds'
      message: string
    }

export function validateTrustedLocalAppDraft(
  draft: TrustedLocalAppFormDraft
): TrustedLocalAppFormValidation {
  const appId = draft.appId.trim()
  if (!TRUSTED_APP_ID_PATTERN.test(appId)) {
    return {
      ok: false,
      field: 'appId',
      message:
        'Use 2–64 lowercase letters, digits, ".", "_" or "-" (starting with a letter or digit).'
    }
  }
  const displayName = draft.displayName.trim()
  if (!displayName || displayName.length > 64 || /[\p{Cc}]/u.test(displayName)) {
    return {
      ok: false,
      field: 'displayName',
      message: 'Enter a display name (1–64 characters, no control characters).'
    }
  }
  const namespaces = parseCommaSeparatedList(draft.allowedNamespacesRaw)
  if (namespaces.length > TRUSTED_APP_MAX_NAMESPACES) {
    return {
      ok: false,
      field: 'allowedNamespaces',
      message: `At most ${TRUSTED_APP_MAX_NAMESPACES} namespace prefixes are allowed.`
    }
  }
  const invalidNamespace = namespaces.find((entry) => !TRUSTED_APP_NAMESPACE_PATTERN.test(entry))
  if (invalidNamespace) {
    return {
      ok: false,
      field: 'allowedNamespaces',
      message: `Invalid namespace prefix "${invalidNamespace}".`
    }
  }
  const presetIds = parseCommaSeparatedList(draft.allowedPresetIdsRaw)
  if (presetIds.length > TRUSTED_APP_MAX_PRESET_IDS) {
    return {
      ok: false,
      field: 'allowedPresetIds',
      message: `At most ${TRUSTED_APP_MAX_PRESET_IDS} preset IDs are allowed.`
    }
  }
  const invalidPreset = presetIds.find((entry) => !BOT_PRESET_ID_PATTERN.test(entry))
  if (invalidPreset) {
    return {
      ok: false,
      field: 'allowedPresetIds',
      message: `Invalid preset ID "${invalidPreset}".`
    }
  }
  return {
    ok: true,
    input: {
      appId,
      displayName,
      ...(namespaces.length > 0 ? { allowedNamespaces: namespaces } : {}),
      ...(presetIds.length > 0 ? { allowedPresetIds: presetIds } : {}),
      ...(draft.defaultAgent ? { defaultAgent: draft.defaultAgent } : {})
    }
  }
}

export async function listTrustedLocalApps(): Promise<TrustedBotAppSummary[]> {
  const result = await callRuntimeRpc<{ apps: TrustedBotAppSummary[] }>(
    ownBotHost().target,
    'bots.trustedApps.list'
  )
  return result.apps
}

export async function registerTrustedLocalApp(
  input: RegisterTrustedLocalAppInput
): Promise<RegisterTrustedLocalAppResult> {
  return callRuntimeRpc<RegisterTrustedLocalAppResult>(
    ownBotHost().target,
    'bots.trustedApps.register',
    input
  )
}

export async function rotateTrustedLocalAppToken(
  appId: string
): Promise<RotateTrustedLocalAppTokenResult> {
  return callRuntimeRpc<RotateTrustedLocalAppTokenResult>(
    ownBotHost().target,
    'bots.trustedApps.rotateToken',
    { appId }
  )
}

export async function revokeTrustedLocalApp(appId: string): Promise<{ revoked: boolean }> {
  return callRuntimeRpc<{ revoked: boolean }>(ownBotHost().target, 'bots.trustedApps.revoke', {
    appId
  })
}
