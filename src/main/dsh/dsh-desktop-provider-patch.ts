import { writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { ScalarTag } from 'yaml'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  flattenPatchRows,
  readPatchRows,
  resolveDshHomeForEnv,
  resolvePatchRow
} from './dsh-configured-model'

const PI_AI_ADAPTER = 'llm-pi-ai'
const ZHURONG_GATEWAY_ADAPTER = 'zhurong-gateway'
/** Adds one route beside the adapter's `providers`, which a patch could only replace as a whole. */
const PROVIDER_ROW_PLUGIN = '@deepseek-ai/dsh-llm-pi-ai/provider'

// The JSON form of a `!!js` value, which DSH evaluates itself.
const EXPRESSION_TAG: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (source) => ({ __jsExpr: source })
}

const isDictionary = (value: unknown): value is Record<string, unknown> =>
  isPlainRecord(value) && !Object.hasOwn(value, '__jsExpr')

function piAiProviders(config: unknown): Record<string, unknown> | undefined {
  const row = config ?? {}
  const providers = isDictionary(row) ? (row.providers ?? {}) : undefined
  return isDictionary(providers) ? providers : undefined
}

async function missingDesktopRoutes(
  env: Readonly<Record<string, string>>
): Promise<[string, Record<string, unknown>][]> {
  const dshHome = resolveDshHomeForEnv(env)
  const [desktop, acp, home] = await Promise.all(
    [join(dshHome, 'profiles', 'desktop'), join(dshHome, 'profiles', 'acp'), dshHome].map(
      (directory) => readPatchRows(join(directory, 'cordis.patch.yml'), [EXPRESSION_TAG])
    )
  )
  if (!desktop.ok || !acp.ok || !home.ok) {
    return []
  }
  // DSH applies the home patch over every profile.
  const desktopRow = resolvePatchRow([...desktop.rows, ...home.rows], PI_AI_ADAPTER)
  const acpRows = [...acp.rows, ...home.rows]
  const acpProviders = piAiProviders(resolvePatchRow(acpRows, PI_AI_ADAPTER).config)
  if (desktopRow.disabled !== 'enabled' || !acpProviders) {
    return []
  }
  // An added row would replace ACP's own route of the same name.
  const acpRoutes = new Set<unknown>(Object.keys(acpProviders))
  for (const row of flattenPatchRows(acpRows)) {
    if (row.name === PROVIDER_ROW_PLUGIN && isDictionary(row.config)) {
      acpRoutes.add(row.config.provider)
    }
  }
  return Object.entries(piAiProviders(desktopRow.config) ?? {}).filter(
    (entry): entry is [string, Record<string, unknown>] =>
      isDictionary(entry[1]) && !acpRoutes.has(entry[0])
  )
}

function zhurongManagedPatchCandidates(env: Readonly<Record<string, string>>): string[] {
  if (readEnvironmentVariable(env, 'ORCA_DSH_DISABLE_ZR_CATALOG') === '1') {
    return []
  }
  const candidates: string[] = []
  const push = (value: string | undefined) => {
    const trimmed = value?.trim()
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed)
    }
  }
  push(readEnvironmentVariable(env, 'ORCA_ZHURONG_DSH_PATCH'))
  if (process.platform !== 'win32') {
    return candidates
  }
  const localAppData = readEnvironmentVariable(env, 'LOCALAPPDATA', 'win32')?.trim()
  if (!localAppData) {
    return candidates
  }
  push(
    join(localAppData, 'Netease', 'ZhurongLauncher', 'User', 'Agent', 'dsh', 'managed.patch.yml')
  )
  // Read-only fallback when LOCALAPPDATA is redirected for isolated runs.
  const systemDrive = readEnvironmentVariable(env, 'SystemDrive', 'win32')?.trim() || 'C:'
  const username =
    readEnvironmentVariable(env, 'USERNAME', 'win32')?.trim() ||
    (() => {
      try {
        return userInfo().username
      } catch {
        return ''
      }
    })()
  if (username) {
    push(
      join(
        `${systemDrive}\\`,
        'Users',
        username,
        'AppData',
        'Local',
        'Netease',
        'ZhurongLauncher',
        'User',
        'Agent',
        'dsh',
        'managed.patch.yml'
      )
    )
  }
  return candidates
}

/** Reads LeiHuo Gateway provider routes from ZhuRong Launcher's `managed.patch.yml` (never writes secrets to disk). */
async function readZhurongGatewayProviders(
  env: Readonly<Record<string, string>>
): Promise<Record<string, Record<string, unknown>>> {
  const hasZrGatewayKey = Boolean(
    readEnvironmentVariable(env, 'ZR_DSH_GATEWAY_KEY')?.trim() ||
    process.env.ZR_DSH_GATEWAY_KEY?.trim()
  )
  const hasLeihuoApiKey = Boolean(
    readEnvironmentVariable(env, 'LEIHUO_API_KEY')?.trim() || process.env.LEIHUO_API_KEY?.trim()
  )
  for (const patchPath of zhurongManagedPatchCandidates(env)) {
    const parsed = await readPatchRows(patchPath, [EXPRESSION_TAG])
    if (!parsed.ok || parsed.rows.length === 0) {
      continue
    }
    const row = resolvePatchRow(parsed.rows, ZHURONG_GATEWAY_ADAPTER)
    const providers = piAiProviders(row.config)
    if (!providers) {
      continue
    }
    const normalized: Record<string, Record<string, unknown>> = {}
    for (const [provider, profile] of Object.entries(providers)) {
      if (!isDictionary(profile)) {
        continue
      }
      const next = { ...profile }
      if (next.apiKeyEnv === 'ZR_DSH_GATEWAY_KEY' && !hasZrGatewayKey && hasLeihuoApiKey) {
        next.apiKeyEnv = 'LEIHUO_API_KEY'
      }
      normalized[provider] = next
    }
    if (Object.keys(normalized).length > 0) {
      return normalized
    }
  }
  return {}
}

/** Arguments that give an ACP launch the DSH Desktop and ZhuRong Gateway provider routes its profile lacks. */
export async function dshDesktopProviderArgs(
  folder: string,
  env: Readonly<Record<string, string>>
): Promise<string[]> {
  try {
    const [routes, zhurongProviders] = await Promise.all([
      missingDesktopRoutes(env),
      readZhurongGatewayProviders(env)
    ])
    const patchEntries: Record<string, unknown>[] = []
    if (routes.length > 0) {
      const insert = routes.map(([provider, profile], index) => ({
        id: `orca-desktop-provider-${index}`,
        name: PROVIDER_ROW_PLUGIN,
        config: { ...profile, provider }
      }))
      patchEntries.push({ insert })
    }
    if (Object.keys(zhurongProviders).length > 0) {
      patchEntries.push({
        id: PI_AI_ADAPTER,
        disabled: false,
        config: { providers: zhurongProviders }
      })
    }
    if (patchEntries.length === 0) {
      return []
    }
    const path = join(folder, 'desktop-providers.patch.json')
    await writeFile(path, JSON.stringify(patchEntries), { mode: 0o600 })
    return ['--patch', path]
  } catch (error) {
    // Desktop's configuration must never stop an ACP profile that works without it.
    console.warn('[dsh] DSH Desktop providers were not added to the ACP launch:', error)
    return []
  }
}
