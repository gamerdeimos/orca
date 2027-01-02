import { app, dialog, Notification } from 'electron'
import { win32 } from 'node:path'
import { isEmbeddedBuild } from '#shared/app-lifecycle/identity/embedded-build'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { ensureWindowsAppDataPath } from './windows-startup/windows-app-data-path'

const OFFICIAL_PROFILE_NAMES = ['orca', 'orca-dev']

function isInside(directory: string, candidate: string): boolean {
  const path = win32.relative(directory.toLowerCase(), candidate.toLowerCase())
  return path === '' || (path !== '..' && !path.startsWith('..\\') && !win32.isAbsolute(path))
}

export function embeddedLaunchRefusal(userDataDir: string, appData: string): string | null {
  if (!userDataDir) {
    return '内置 Orca 只能由 Web Timeline 打开：启动时没有指定自己的数据目录。'
  }
  const ownData = win32.resolve(userDataDir)
  const official = OFFICIAL_PROFILE_NAMES.some((name) =>
    isInside(win32.join(appData, name), ownData)
  )
  return official ? `内置 Orca 不能使用官方版 Orca 的数据目录：${ownData}` : null
}

export function refuseUnownedEmbeddedLaunch(): boolean {
  if (!isEmbeddedBuild()) {
    return false
  }
  ensureWindowsAppDataPath(app)
  const refusal = embeddedLaunchRefusal(
    app.commandLine.getSwitchValue('user-data-dir'),
    app.getPath('appData')
  )
  if (!refusal) {
    withholdNotificationRegistration()
    return false
  }
  console.error(`[embedded-build] ${refusal}`)
  if (!isBackgroundLaunch()) {
    dialog.showErrorBox('Orca', refusal)
  }
  app.exit(1)
  return true
}

function withholdNotificationRegistration(): void {
  Notification.isSupported = () => false
  app.commandLine.appendSwitch('disable-notifications')
}
