import { win32 } from 'node:path'

export const EMBEDDED_APP_NAME = 'TimelineOrca'
export const EMBEDDED_APP_ID = 'com.gamerdeimos.timeline-orca'

export function isEmbeddedBuild(execPath: string = process.execPath): boolean {
  return win32.basename(execPath).toLowerCase() === `${EMBEDDED_APP_NAME}.exe`.toLowerCase()
}
