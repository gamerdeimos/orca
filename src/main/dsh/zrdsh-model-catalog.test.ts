import { describe, expect, it } from 'vitest'
import { dshInstallDirectories } from './dsh-install-directories'
import {
  DSH_DEFAULT_BOT_MODEL,
  parseZrdshModelCatalogJson,
  readZrdshModelCatalog,
  resolveZrdshCliPath
} from './zrdsh-model-catalog'

const SAMPLE_ZR_CATALOG = JSON.stringify({
  ok: true,
  data: {
    default: { provider: 'leihuo_ai', model: 'deepseek-flash' },
    models: [
      {
        id: 'leihuo_ai/deepseek-flash',
        name: 'DeepSeek V4.1 Flash',
        efforts: ['low', 'medium', 'high', 'max']
      },
      {
        id: 'leihuo_ai_gemini/gemini-4-neon',
        name: 'Gemini 4 Neon',
        efforts: ['low', 'medium', 'high', 'xhigh']
      },
      {
        id: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
        name: 'GPT-6.3 Astra Privacy Risk',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        timelineMemoryFilter: true
      }
    ]
  }
})

describe('ZRDSH LeiHuo Gateway model catalog for dsh', () => {
  it('parses LeiHuo Gateway catalog, preserves privacyRisk/timelineMemoryFilter, and selects Neon as default', () => {
    const parsed = parseZrdshModelCatalogJson(SAMPLE_ZR_CATALOG)
    expect(parsed).not.toBeNull()
    expect(parsed?.defaultModelId).toBe(DSH_DEFAULT_BOT_MODEL)

    const neon = parsed?.models.find((m) => m.id === 'leihuo_ai_gemini/gemini-4-neon')
    const astra = parsed?.models.find((m) => m.id === 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk')
    expect(neon).toMatchObject({
      id: 'leihuo_ai_gemini/gemini-4-neon',
      label: 'Gemini 4 Neon',
      isDefault: true,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'XHigh' }
      ]
    })
    expect(neon?.privacyRisk).toBeUndefined()
    expect(astra).toMatchObject({
      id: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
      label: 'GPT-6.3 Astra Privacy Risk',
      isDefault: false,
      timelineMemoryFilter: true,
      privacyRisk: true
    })
  })

  it('falls back to leihuo_ai/gemini-4-neon then leihuo_ai/deepseek-flash when primary Neon is absent', () => {
    const fallbackOnly = parseZrdshModelCatalogJson(
      JSON.stringify({
        ok: true,
        data: {
          models: [
            { id: 'leihuo_ai/deepseek-flash', name: 'DeepSeek Flash', efforts: ['low'] },
            { id: 'leihuo_ai/gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['high'] }
          ]
        }
      })
    )
    expect(fallbackOnly?.defaultModelId).toBe('leihuo_ai/gemini-4-neon')
    expect(fallbackOnly?.models.find((m) => m.id === 'leihuo_ai/gemini-4-neon')?.isDefault).toBe(
      true
    )
  })

  it('reads live catalog through injected zr exec and returns actionable errors when zr is absent or fails', async () => {
    const ok = await readZrdshModelCatalog({
      resolveCli: async () => 'C:\\Program Files\\Netease\\Zhurong-Launcher\\CLI\\zr.exe',
      execImpl: async (_file, args) => {
        expect(args).toEqual(['agent', 'model', 'list', '--backend', 'dsh', '--json'])
        return { stdout: SAMPLE_ZR_CATALOG, stderr: '' }
      }
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.models).toHaveLength(3)
      expect(ok.defaultModelId).toBe('leihuo_ai_gemini/gemini-4-neon')
    }

    const missing = await readZrdshModelCatalog({ resolveCli: async () => null })
    expect(missing).toMatchObject({ ok: false, reason: 'zr_missing', cliPath: null })

    const failed = await readZrdshModelCatalog({
      resolveCli: async () => 'C:\\zr.exe',
      execImpl: async () => {
        throw new Error('gateway unreachable')
      }
    })
    expect(failed).toMatchObject({ ok: false, reason: 'zr_exec_failed' })
    if (!failed.ok) {
      expect(failed.message).toContain('gateway unreachable')
    }
  })

  it('resolves zr.exe from explicit ORCA_ZR_BIN override and includes explicit ORCA_DSH_BIN dir in dshInstallDirectories', async () => {
    const resolved = await resolveZrdshCliPath(
      { ORCA_ZR_BIN: 'D:\\tools\\zr.exe' },
      'win32',
      async (p) => p === 'D:\\tools\\zr.exe'
    )
    expect(resolved).toBe('D:\\tools\\zr.exe')

    const dirs = dshInstallDirectories({
      env: { ORCA_DSH_BIN: 'D:\\custom\\dsh\\dsh.cmd' },
      homePath: 'G:\\isolated-home'
    })
    expect(dirs[0]).toBe('D:\\custom\\dsh')
  })
})
