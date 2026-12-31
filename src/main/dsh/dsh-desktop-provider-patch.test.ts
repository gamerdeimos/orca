import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { dshDesktopProviderArgs } from './dsh-desktop-provider-patch'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const DESKTOP = 'profiles/desktop/cordis.patch.yml'
const ACP = 'profiles/acp/cordis.patch.yml'

function providerArgs(files: Record<string, string>): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-providers-'))
  folders.push(root)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return dshDesktopProviderArgs(root, { DSH_HOME: root })
}

it('adds each Desktop route that ACP lacks as its own row, with its values verbatim', async () => {
  const [flag, path] = await providerArgs({
    [DESKTOP]: `- id: llm-pi-ai
  config:
    providers:
      shared: { displayName: Desktop }
      azure: { apiVersion: 2024-10-21, baseURL: !!js process.env.BASE }
      acp-row: { displayName: Desktop }
      home-row: { displayName: Desktop }
      dynamic: !!js process.env.PROFILE
      plain: { displayName: Plain }
`,
    [ACP]: `- id: llm-pi-ai
  config: { providers: { shared: { displayName: ACP } } }
- insert:
    - { id: a, name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: { provider: acp-row } }
`,
    'cordis.patch.yml': `- insert:
    - { id: b, name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: { provider: home-row } }
`
  })
  expect(flag).toBe('--patch')
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([
    {
      insert: [
        {
          id: 'orca-desktop-provider-0',
          name: '@deepseek-ai/dsh-llm-pi-ai/provider',
          config: {
            provider: 'azure',
            apiVersion: '2024-10-21',
            baseURL: { __jsExpr: 'process.env.BASE' }
          }
        },
        {
          id: 'orca-desktop-provider-1',
          name: '@deepseek-ai/dsh-llm-pi-ai/provider',
          config: { provider: 'plain', displayName: 'Plain' }
        }
      ]
    }
  ])
})

it('adds nothing when Desktop disables the adapter or the ACP routes are unknown', async () => {
  const desktop = '- { id: llm-pi-ai, config: { providers: { a: {} } } }'
  const disabled = '- { id: llm-pi-ai, disabled: true, config: { providers: { a: {} } } }'
  const dynamic = '- { id: llm-pi-ai, config: { providers: !!js process.env.ROUTES } }'
  expect(await providerArgs({ [DESKTOP]: desktop })).toHaveLength(2)
  expect(await providerArgs({ [DESKTOP]: disabled })).toEqual([])
  expect(await providerArgs({ [DESKTOP]: desktop, [ACP]: 'not: [a list' })).toEqual([])
  expect(await providerArgs({ [DESKTOP]: desktop, [ACP]: dynamic })).toEqual([])
})

it('injects zhurong-gateway LeiHuo providers into llm-pi-ai and maps apiKeyEnv to LEIHUO_API_KEY when ZR_DSH_GATEWAY_KEY is unset', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-zhurong-providers-'))
  folders.push(root)
  const managedPatch = join(root, 'managed.patch.yml')
  writeFileSync(
    managedPatch,
    `- id: zhurong-gateway
  config:
    providers:
      leihuo_ai_gemini:
        displayName: Leihuo AI - Gemini
        apiKeyEnv: ZR_DSH_GATEWAY_KEY
        api: google-generative-ai
        baseURL: https://ai.leihuo.netease.com/v1beta
        models:
          - id: gemini-4-neon
            name: Gemini 4 Neon
`
  )
  const [flag, outPath] = await dshDesktopProviderArgs(root, {
    DSH_HOME: root,
    ORCA_ZHURONG_DSH_PATCH: managedPatch,
    LEIHUO_API_KEY: 'placeholder-test-only'
  })
  expect(flag).toBe('--patch')
  expect(JSON.parse(readFileSync(outPath, 'utf8'))).toEqual([
    {
      id: 'llm-pi-ai',
      disabled: false,
      config: {
        providers: {
          leihuo_ai_gemini: {
            displayName: 'Leihuo AI - Gemini',
            apiKeyEnv: 'LEIHUO_API_KEY',
            api: 'google-generative-ai',
            baseURL: 'https://ai.leihuo.netease.com/v1beta',
            models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }]
          }
        }
      }
    }
  ])
})
