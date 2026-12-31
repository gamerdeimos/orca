// ZRDSH (ZhuRong Launcher `zr.exe`) LeiHuo Gateway model catalog reader for `dsh`.
// Preserves privacy-risk / timelineMemoryFilter metadata so callers can distinguish
// compliant Neon routes from privacy-risk Astra routes, and fails cleanly when `zr.exe` is absent.
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'

const execFileAsync = promisify(execFile)

export const DSH_DEFAULT_BOT_MODEL = 'leihuo_ai_gemini/gemini-4-neon' as const
export const DSH_FALLBACK_BOT_MODELS = [
  'leihuo_ai/gemini-4-neon',
  'leihuo_ai/deepseek-flash'
] as const

const ZR_MODEL_LIST_TIMEOUT_MS = 10_000
const ZR_MODEL_LIST_MAX_BUFFER = 4 * 1024 * 1024

export type ZrdshCatalogExec = (
  file: string,
  args: readonly string[],
  options: {
    timeout: number
    maxBuffer: number
    windowsHide: boolean
    signal?: AbortSignal
  }
) => Promise<{ stdout: string; stderr: string }>

export type ZrdshCatalogReadResult =
  | {
      ok: true
      cliPath: string
      models: AgentSessionModelOption[]
      defaultModelId?: string
    }
  | {
      ok: false
      cliPath: string | null
      reason: 'zr_missing' | 'zr_exec_failed' | 'zr_invalid_catalog'
      message: string
    }

function candidateZrdshCliPaths(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): string[] {
  const candidates: string[] = []
  const push = (value: string | undefined) => {
    const trimmed = value?.trim()
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed)
    }
  }
  push(readEnvironmentVariable(env, 'ORCA_ZR_BIN', platform))
  push(readEnvironmentVariable(env, 'ZR_BIN', platform))

  const binaryName = platform === 'win32' ? 'zr.exe' : 'zr'
  const pathValue = readEnvironmentVariable(env, 'PATH', platform)
  if (pathValue) {
    for (const rawDir of pathValue.split(delimiter)) {
      const dir = rawDir.trim().replace(/^"|"$/g, '')
      if (dir) {
        push(join(dir, binaryName))
      }
    }
  }
  if (platform === 'win32') {
    const programFiles = readEnvironmentVariable(env, 'ProgramFiles', platform)?.trim()
    const localAppData = readEnvironmentVariable(env, 'LOCALAPPDATA', platform)?.trim()
    if (programFiles) {
      push(join(programFiles, 'Netease', 'Zhurong-Launcher', 'Zhurong-Launcher', 'CLI', 'zr.exe'))
      push(join(programFiles, 'Netease', 'Zhurong-Launcher', 'CLI', 'zr.exe'))
    }
    push('C:\\Program Files\\Netease\\Zhurong-Launcher\\Zhurong-Launcher\\CLI\\zr.exe')
    push('C:\\Program Files\\Netease\\Zhurong-Launcher\\CLI\\zr.exe')
    if (localAppData) {
      push(join(localAppData, 'Programs', 'Zhurong-Launcher', 'CLI', 'zr.exe'))
    }
  }
  return candidates
}

/** Resolves an installed `zr.exe` / `zr` CLI executable without touching host user profile data. */
export async function resolveZrdshCliPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  existsImpl: (filePath: string) => Promise<boolean> = (filePath) =>
    access(filePath).then(
      () => true,
      () => false
    )
): Promise<string | null> {
  for (const candidate of candidateZrdshCliPaths(env, platform)) {
    if (await existsImpl(candidate)) {
      return candidate
    }
  }
  return null
}

function formatEffortLabel(value: string): string {
  if (!value) {
    return value
  }
  return value === 'xhigh' ? 'XHigh' : `${value[0]!.toUpperCase()}${value.slice(1)}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Parses `zr agent model list --backend dsh --json` into Orca model catalog entries. */
export function parseZrdshModelCatalogJson(raw: string): {
  models: AgentSessionModelOption[]
  defaultModelId?: string
} | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed.ok !== true || !isPlainObject(parsed.data)) {
    return null
  }
  const rawModels = parsed.data.models
  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    return null
  }

  let zrDefaultId: string | undefined
  if (isPlainObject(parsed.data.default)) {
    const provider =
      typeof parsed.data.default.provider === 'string' ? parsed.data.default.provider.trim() : ''
    const model =
      typeof parsed.data.default.model === 'string' ? parsed.data.default.model.trim() : ''
    if (provider && model) {
      zrDefaultId = `${provider}/${model}`
    }
  }

  const models: AgentSessionModelOption[] = []
  const seenIds = new Set<string>()
  for (const entry of rawModels) {
    if (!isPlainObject(entry)) {
      continue
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id || seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    const label = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id
    const efforts = Array.isArray(entry.efforts)
      ? entry.efforts
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((value) => ({ value: value.trim(), label: formatEffortLabel(value.trim()) }))
      : []
    const timelineMemoryFilter =
      typeof entry.timelineMemoryFilter === 'boolean' ? entry.timelineMemoryFilter : undefined
    const privacyRisk = /-privacy-risk$/i.test(id) ? true : undefined
    models.push({
      id,
      label,
      isDefault: false,
      efforts,
      ...(timelineMemoryFilter !== undefined ? { timelineMemoryFilter } : {}),
      ...(privacyRisk !== undefined ? { privacyRisk } : {})
    })
  }
  if (models.length === 0) {
    return null
  }

  const preferredOrder = [DSH_DEFAULT_BOT_MODEL, ...DSH_FALLBACK_BOT_MODELS, zrDefaultId].filter(
    (candidate): candidate is string => Boolean(candidate)
  )
  const chosenDefault = preferredOrder.find((candidate) => seenIds.has(candidate)) ?? models[0]!.id
  const normalized = models.map((model) => ({
    ...model,
    isDefault: model.id === chosenDefault
  }))
  return { models: normalized, defaultModelId: chosenDefault }
}

/** Queries ZRDSH (`zr agent model list --backend dsh --json`) for the live LeiHuo Gateway model catalog. */
export async function readZrdshModelCatalog(
  options: {
    env?: Readonly<Record<string, string | undefined>>
    platform?: NodeJS.Platform
    signal?: AbortSignal
    resolveCli?: () => Promise<string | null>
    execImpl?: ZrdshCatalogExec
  } = {}
): Promise<ZrdshCatalogReadResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const cliPath = options.resolveCli
    ? await options.resolveCli()
    : await resolveZrdshCliPath(env, platform)
  if (!cliPath) {
    return {
      ok: false,
      cliPath: null,
      reason: 'zr_missing',
      message:
        'ZRDSH CLI (`zr.exe`) was not found on PATH or standard ZhuRong-Launcher install directories.'
    }
  }
  const runExec: ZrdshCatalogExec =
    options.execImpl ??
    (async (file, args, execOpts) => {
      const result = await execFileAsync(file, [...args], {
        encoding: 'utf8',
        timeout: execOpts.timeout,
        maxBuffer: execOpts.maxBuffer,
        windowsHide: execOpts.windowsHide,
        signal: execOpts.signal
      })
      return { stdout: result.stdout, stderr: result.stderr }
    })
  let stdout: string
  try {
    const res = await runExec(cliPath, ['agent', 'model', 'list', '--backend', 'dsh', '--json'], {
      timeout: ZR_MODEL_LIST_TIMEOUT_MS,
      maxBuffer: ZR_MODEL_LIST_MAX_BUFFER,
      windowsHide: true,
      signal: options.signal
    })
    stdout = res.stdout
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      cliPath,
      reason: 'zr_exec_failed',
      message: `ZRDSH model catalog command failed (${cliPath}): ${detail}`
    }
  }
  const parsed = parseZrdshModelCatalogJson(stdout)
  if (!parsed) {
    return {
      ok: false,
      cliPath,
      reason: 'zr_invalid_catalog',
      message: `ZRDSH CLI (${cliPath}) returned an invalid or empty dsh model catalog payload.`
    }
  }
  return {
    ok: true,
    cliPath,
    models: parsed.models,
    defaultModelId: parsed.defaultModelId
  }
}
