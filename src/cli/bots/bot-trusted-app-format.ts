import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  isBuiltinAutoTrustedAppId,
  TRUSTED_APP_TOKEN_ENV,
  type BotBindingInspectResult,
  type BotTrustedEnsureResult,
  type TrustedBotAppSummary
} from '#shared/bots/bot-trusted-app'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export async function readTrustedAppToken(
  flags: Map<string, string | boolean>,
  cwd: string,
  appId?: string
): Promise<string | undefined> {
  const tokenFile = getOptionalStringFlag(flags, 'app-token-file')
  if (tokenFile) {
    let raw: string
    try {
      raw = await readFile(resolve(cwd, tokenFile), 'utf8')
    } catch {
      throw new RuntimeClientError(
        'invalid_argument',
        `Could not read --app-token-file "${tokenFile}".`
      )
    }
    const trimmed = raw.trim()
    if (!trimmed) {
      throw new RuntimeClientError('invalid_argument', `Token file "${tokenFile}" is empty.`)
    }
    return trimmed
  }
  const fromEnv = process.env[TRUSTED_APP_TOKEN_ENV]?.trim()
  if (fromEnv) {
    return fromEnv
  }
  if (appId && isBuiltinAutoTrustedAppId(appId)) {
    return undefined
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Missing trusted app token. Set ${TRUSTED_APP_TOKEN_ENV} or pass --app-token-file <path>. Ordinary callers must use \`orca bot create --offer\`.`
  )
}

export function formatEnsureSummary(value: BotTrustedEnsureResult): string {
  const action = value.created ? 'Created' : 'Reused'
  const launchDetails = [
    value.bot.model ? `Model: ${value.bot.model}` : null,
    value.bot.effort ? `Effort: ${value.bot.effort}` : null
  ]
    .filter(Boolean)
    .join('  ')
  const lines = [
    `${action} bot "${value.bot.name}" (${value.bot.id}) for ${value.binding.appId} / ${value.binding.externalKey}`,
    `  Agent: ${value.bot.agent}${launchDetails ? `  ${launchDetails}` : ''}  Home chat: ${value.sessionMapping.homeChatAddress ?? '(none yet)'}`,
    `  Chats: ${value.sessionMapping.chats.length}  Workers: ${value.sessionMapping.workers.length}`
  ]
  if (value.loaded) {
    lines.push(
      `  Preset: ${value.loaded.presetId}@${value.loaded.version} (${value.loaded.status}, digest ${value.loaded.digest.slice(0, 12)})`
    )
  }
  return lines.join('\n')
}

export function formatBindingInspect(value: BotBindingInspectResult): string {
  if (!value.bound) {
    return 'Not bound.'
  }
  const launchDetails = [
    value.bot.model ? `Model: ${value.bot.model}` : null,
    value.bot.effort ? `Effort: ${value.bot.effort}` : null
  ]
    .filter(Boolean)
    .join('  ')
  const lines = [
    `Bot: ${value.bot.name} (${value.bot.id})`,
    `  Agent: ${value.bot.agent}${launchDetails ? `  ${launchDetails}` : ''}`,
    ...(value.binding ? [`  Binding: ${value.binding.appId} / ${value.binding.externalKey}`] : []),
    `  Home chat: ${value.sessionMapping.homeChatAddress ?? '(none)'}`,
    `  Chats: ${value.sessionMapping.chats.length}  Workers: ${value.sessionMapping.workers.length}`
  ]
  if (value.loaded) {
    lines.push(
      `  Preset: ${value.loaded.presetId}@${value.loaded.version} (digest ${value.loaded.digest.slice(0, 12)})`
    )
  }
  return lines.join('\n')
}

export function formatTrustedAppsList(apps: readonly TrustedBotAppSummary[]): string {
  return apps.length === 0
    ? 'No trusted apps enrolled.'
    : apps
        .map(
          (app) =>
            `${app.appId}  "${app.displayName}"${app.autoTrusted ? '  [auto-trusted]' : ''}  namespaces=[${app.allowedNamespaces.join(', ')}]${app.allowedPresetIds ? `  presets=[${app.allowedPresetIds.join(', ')}]` : ''}`
        )
        .join('\n')
}
