// Prevents fork-packaged builds (marked with `orcaAutoUpdateDisabled: true` in app.asar/package.json)
// from querying or silently overwriting themselves with official stablyai/orca releases.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'

let memoizedRead: Promise<boolean> | undefined
let resolvedDisabled = false

async function readFlagFromAppPath(appPath: string | null): Promise<boolean> {
  if (!appPath) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8'))
    return Boolean(
      parsed &&
      typeof parsed === 'object' &&
      'orcaAutoUpdateDisabled' in parsed &&
      parsed.orcaAutoUpdateDisabled === true
    )
  } catch {
    return false
  }
}

/** Async read of build-time `orcaAutoUpdateDisabled` marker; caches result for synchronous guards. */
export function readForkAutoUpdateDisabled(options?: {
  appPath?: string | null
}): Promise<boolean> {
  if (options && 'appPath' in options) {
    return readFlagFromAppPath(options.appPath ?? null)
  }
  if (!memoizedRead) {
    const appPath = typeof app.getAppPath === 'function' ? app.getAppPath() : null
    memoizedRead = readFlagFromAppPath(appPath).then((disabled) => {
      resolvedDisabled = disabled
      return disabled
    })
  }
  return memoizedRead
}

/** Synchronous guard after `readForkAutoUpdateDisabled()` has resolved during updater setup. */
export function isForkAutoUpdateDisabled(): boolean {
  return resolvedDisabled
}
