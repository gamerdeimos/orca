import { describe, expect, it, vi } from 'vitest'
import { isEmbeddedBuild } from '#shared/app-lifecycle/identity/embedded-build'
import { embeddedLaunchRefusal } from './embedded-build-launch'

vi.mock('electron', () => ({ app: {}, dialog: {}, Notification: {} }))

const APP_DATA = 'C:\\Users\\me\\AppData\\Roaming'

describe('embedded build launch', () => {
  it.each([
    '',
    `${APP_DATA}\\orca`,
    `${APP_DATA}\\Orca\\`,
    `${APP_DATA}/orca/profiles`,
    `${APP_DATA}\\other\\..\\orca`,
    `${APP_DATA}\\orca-dev`
  ])('refuses %j', (userDataDir) => {
    expect(embeddedLaunchRefusal(userDataDir, APP_DATA)).not.toBeNull()
  })

  it.each(['C:\\Studio\\orca\\user-data', `${APP_DATA}\\orca-timeline`])(
    'accepts its own data directory %j',
    (userDataDir) => {
      expect(embeddedLaunchRefusal(userDataDir, APP_DATA)).toBeNull()
    }
  )

  it('never mistakes the official executable for the embedded one', () => {
    expect(isEmbeddedBuild('C:\\Studio\\tool\\orca\\TimelineOrca.exe')).toBe(true)
    expect(isEmbeddedBuild('C:\\Programs\\Orca\\Orca.exe')).toBe(false)
  })
})
