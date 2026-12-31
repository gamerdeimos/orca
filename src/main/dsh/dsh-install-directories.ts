import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { isLocalWindowsDrivePath } from '#shared/shell/command-resolution/windows-codex-msix-parsing'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { windowsRegisteredInstallDirectories } from '../windows/windows-registered-install-directories'

// electron-builder's APP_GUID for DSH: UUID v5 of com.deepseek.dsh.
const WINDOWS_INSTALL_KEY = 'Software\\1bf39983-50d0-5fe0-9ef4-cece76f67c5e'

function pushUnique(target: string[], value: string | undefined): void {
  const trimmed = value?.trim()
  if (trimmed && !target.includes(trimmed)) {
    target.push(trimmed)
  }
}

function resolveRealWindowsUserHome(
  env: Readonly<Record<string, string | undefined>>
): string | null {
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
  if (!username) {
    return null
  }
  return join(`${systemDrive}\\`, 'Users', username)
}

/** Where DSH's installers put its command, for a lookup that PATH misses. */
export function dshInstallDirectories(input: {
  env: Readonly<Record<string, string | undefined>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  const dirs: string[] = []
  pushUnique(dirs, readEnvironmentVariable(env, 'ORCA_DSH_DIR'))
  const explicitBin =
    readEnvironmentVariable(env, 'ORCA_DSH_BIN')?.trim() ||
    readEnvironmentVariable(env, 'DSH_BIN')?.trim()
  if (explicitBin) {
    pushUnique(dirs, dirname(explicitBin))
  }

  if (process.platform === 'darwin') {
    pushUnique(dirs, '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin')
    pushUnique(
      dirs,
      join(
        homePath,
        'Applications',
        'DeepSeek Harness.app',
        'Contents',
        'Resources',
        'runtime',
        'cli',
        'bin'
      )
    )
    pushUnique(dirs, join(homePath, '.local', 'bin'))
    pushUnique(dirs, '/usr/local/bin')
    return dirs
  }
  if (process.platform === 'win32') {
    const appData =
      readEnvironmentVariable(env, 'APPDATA', 'win32')?.trim() ||
      join(homePath, 'AppData', 'Roaming')
    const localAppData =
      readEnvironmentVariable(env, 'LOCALAPPDATA', 'win32')?.trim() ||
      join(homePath, 'AppData', 'Local')
    const programFiles =
      readEnvironmentVariable(env, 'ProgramFiles', 'win32')?.trim() || 'C:\\Program Files'
    pushUnique(
      dirs,
      join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    )
    pushUnique(dirs, join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'))
    // Each folder becomes one search path entry: never a share, never a second entry.
    const registered = windowsRegisteredInstallDirectories(WINDOWS_INSTALL_KEY).filter(
      (dir) => isLocalWindowsDrivePath(dir) && !/[;\0\r\n"]/.test(dir)
    )
    for (const dir of registered) {
      pushUnique(dirs, join(dir, 'resources', 'runtime', 'cli', 'bin'))
    }
    // Prefer npm-installed `@deepseek-ai/dsh` before `.local\bin` wrappers that depend on host USERPROFILE.
    pushUnique(dirs, join(appData, 'npm'))
    pushUnique(dirs, join(homePath, '.local', 'bin'))

    // When USERPROFILE/APPDATA are redirected for isolated runs, keep read-only discovery of the
    // machine's installed CLI binaries without ever writing to the real user profile.
    const realHome = resolveRealWindowsUserHome(env)
    if (realHome && realHome.toLowerCase() !== homePath.toLowerCase()) {
      pushUnique(
        dirs,
        join(
          realHome,
          'AppData',
          'Local',
          'Programs',
          'DeepSeek Harness',
          'resources',
          'runtime',
          'cli',
          'bin'
        )
      )
      pushUnique(dirs, join(realHome, 'AppData', 'Roaming', 'npm'))
      pushUnique(dirs, join(realHome, '.local', 'bin'))
    }
    return dirs
  }
  pushUnique(dirs, join(homePath, '.local', 'bin'))
  pushUnique(dirs, '/usr/local/bin')
  return dirs
}
