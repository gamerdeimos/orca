const { existsSync } = require('node:fs')
const { join } = require('node:path')

process.env.ORCA_FORK_DISABLE_AUTO_UPDATE = '1'

const release = require('./electron-builder.config.cjs')

const EMBEDDED_APP_NAME = 'TimelineOrca'

module.exports = {
  ...release,
  appId: 'com.gamerdeimos.timeline-orca',
  productName: EMBEDDED_APP_NAME,
  protocols: [],
  extraMetadata: { ...release.extraMetadata, name: 'timeline-orca' },
  win: { ...release.win, executableName: EMBEDDED_APP_NAME },
  afterPack: async (context) => {
    await release.afterPack(context)
    if (
      !existsSync(join(context.appOutDir, `${EMBEDDED_APP_NAME}.exe`)) ||
      existsSync(join(context.appOutDir, 'Orca.exe'))
    ) {
      throw new Error(`Embedded build must ship only ${EMBEDDED_APP_NAME}.exe`)
    }
  }
}
