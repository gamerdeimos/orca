import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildDshProjectWriteGuardScript,
  evaluateProjectWriteTarget,
  extractProjectWriteBoundaryFromInstructions
} from './bot-project-fs-guard'
import { formatBotProjectScopeBlock } from './turns/bot-preamble'

const PROJECT_A_ID = 'a'.repeat(64)
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('bot-project-fs-guard project-root write boundary enforcement', () => {
  it('allows writes inside projectRoot and partitioned memory while denying outside paths and parent traversal', async () => {
    const root = await makeTempDir('orca-fs-guard-')
    const projA = join(root, 'proj-a')
    const projB = join(root, 'proj-b')
    const botHome = join(root, 'bot-home')
    const memA = join(botHome, 'projects', PROJECT_A_ID)
    await mkdir(projA, { recursive: true })
    await mkdir(projB, { recursive: true })
    await mkdir(memA, { recursive: true })

    const insideNewFile = await evaluateProjectWriteTarget({
      targetPath: join(projA, 'nested', 'script.json'),
      projectRoot: projA,
      projectMemoryRoot: memA
    })
    expect(insideNewFile.allowed).toBe(true)

    const insideMemory = await evaluateProjectWriteTarget({
      targetPath: join(memA, 'MEMORY.md'),
      projectRoot: projA,
      projectMemoryRoot: memA
    })
    expect(insideMemory.allowed).toBe(true)

    const siblingWrite = await evaluateProjectWriteTarget({
      targetPath: join(projB, 'timeline.json'),
      projectRoot: projA,
      projectMemoryRoot: memA
    })
    expect(siblingWrite.allowed).toBe(false)

    const traversalWrite = await evaluateProjectWriteTarget({
      targetPath: join(projA, '..', 'proj-b', 'escape.txt'),
      projectRoot: projA,
      projectMemoryRoot: memA
    })
    expect(traversalWrite.allowed).toBe(false)

    const botSharedMemoryWrite = await evaluateProjectWriteTarget({
      targetPath: join(botHome, 'MEMORY.md'),
      projectRoot: projA,
      projectMemoryRoot: memA
    })
    expect(botSharedMemoryWrite.allowed).toBe(false)
  })

  it('extracts project boundary from preamble block and enforces tools/pre-execute guard in generated DSH plugin script', async () => {
    const root = await makeTempDir('orca-dsh-guard-')
    const projA = join(root, 'proj-a')
    const projB = join(root, 'proj-b')
    const botHome = join(root, 'bot-home')
    await mkdir(projA, { recursive: true })
    await mkdir(projB, { recursive: true })
    await mkdir(join(botHome, 'projects', PROJECT_A_ID), { recursive: true })
    await writeFile(join(projA, 'keep.txt'), 'ok')

    const scopeText = formatBotProjectScopeBlock({
      projectId: PROJECT_A_ID,
      projectName: 'Alpha',
      projectRoot: projA
    })
    const boundary = extractProjectWriteBoundaryFromInstructions(scopeText, botHome)
    expect(boundary).toEqual({
      projectId: PROJECT_A_ID,
      projectRoot: projA,
      projectMemoryRoot: join(botHome, 'projects', PROJECT_A_ID)
    })

    // Execute the generated Cordis pre-execute guard snippet through a Cordis-faithful waterfall
    // matching @deepseek-ai/cordis + @deepseek-ai/dsh-tools/lib/pipeline.js (`tools/pre-execute`).
    type PreExecuteGate = { kind: 'allow' } | { kind: 'deny'; reason: string } | { kind: 'ask' }
    type WaterfallListener = (
      event: unknown,
      next: () => Promise<PreExecuteGate> | PreExecuteGate
    ) => Promise<PreExecuteGate> | PreExecuteGate
    const snippet = buildDshProjectWriteGuardScript(boundary!)
    const hooks = new Map<string, WaterfallListener[]>()
    const agentCreatedHandlers: ((event: { agent: { session: unknown } }) => void)[] = []
    const registeredWritableRoots: { session: unknown; directory: string }[] = []
    const cordisCtx = {
      sandboxPolicy: {
        registerWritableRoot: (session: unknown, directory: string) => {
          registeredWritableRoots.push({ session, directory })
        }
      },
      on: (name: string, fn: WaterfallListener) => {
        if (name === 'agent/created') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test dispatcher routes agent/created separately from tools/pre-execute
          agentCreatedHandlers.push(
            fn as unknown as (event: { agent: { session: unknown } }) => void
          )
          return
        }
        const list = hooks.get(name) ?? []
        list.push(fn)
        hooks.set(name, list)
      },
      waterfall: async (
        thisArg: unknown,
        name: string,
        exec: unknown,
        inner: () => Promise<PreExecuteGate>
      ): Promise<PreExecuteGate> => {
        const callbacks = [...(hooks.get(name) ?? [])]
        const dispatch = (): Promise<PreExecuteGate> | PreExecuteGate => {
          const callback = callbacks.shift()
          if (!callback) {
            return inner()
          }
          let called = false
          const next = () => {
            if (called) {
              throw new Error('next() called multiple times')
            }
            called = true
            return dispatch()
          }
          return Reflect.apply(callback, thisArg, [exec, next])
        }
        return await dispatch()
      }
    }
    const fs = await import('node:fs')
    const path = await import('node:path')
    // oxlint-disable-next-line typescript/no-implied-eval -- SAFETY: unit test evaluates the locally generated DSH plugin guard snippet
    const register = new Function('ctx', 'fs', 'path', snippet) as (
      ctx: typeof cordisCtx,
      fsMod: typeof fs,
      pathMod: typeof path
    ) => void
    register(cordisCtx, fs, path)
    expect(hooks.get('tools/pre-execute')).toHaveLength(1)
    expect(agentCreatedHandlers).toHaveLength(1)

    // agent/created must register canonical projectRoot and projectMemoryRoot with DSH sandboxPolicy
    // so workspace-write allows writes inside projectRoot even when session cwd is the bot home folder.
    const fakeSession = { id: 'sess-1' }
    agentCreatedHandlers[0]!({ agent: { session: fakeSession } })
    expect(registeredWritableRoots).toEqual(
      expect.arrayContaining([
        { session: fakeSession, directory: fs.realpathSync(projA) },
        {
          session: fakeSession,
          directory: fs.realpathSync(join(botHome, 'projects', PROJECT_A_ID))
        }
      ])
    )

    let downstreamCount = 0
    const runWaterfall = async (exec: unknown): Promise<PreExecuteGate> => {
      const gate = await cordisCtx.waterfall({}, 'tools/pre-execute', exec, () => {
        downstreamCount += 1
        return Promise.resolve({ kind: 'allow' })
      })
      // Mirror dsh-tools pipeline.js:387 which immediately reads gate.kind.
      expect(gate).toBeDefined()
      expect(typeof gate.kind).toBe('string')
      return gate
    }

    // Read-only tools (read / glob / working_directory / list_agents) must forward via next() and resolve { kind: 'allow' }.
    for (const roTool of ['read', 'glob', 'working_directory', 'list_agents']) {
      const gate = await runWaterfall({
        name: roTool,
        arguments: { filePath: join(projB, 'ref.txt') },
        agent: { session: { cwd: projA } }
      })
      expect(gate).toEqual({ kind: 'allow' })
    }
    expect(downstreamCount).toBe(4)

    // Allowed write inside projectRoot using DSH exec.arguments.filePath + agent.session.cwd.
    const allowedAbsWrite = await runWaterfall({
      name: 'write',
      arguments: { filePath: join(projA, 'scene.json') },
      agent: { session: { cwd: projA } }
    })
    expect(allowedAbsWrite).toEqual({ kind: 'allow' })

    const allowedRelWrite = await runWaterfall({
      name: 'write',
      arguments: { filePath: 'nested/check.txt' },
      agent: { session: { cwd: projA } }
    })
    expect(allowedRelWrite).toEqual({ kind: 'allow' })

    const allowedMemoryWrite = await runWaterfall({
      name: 'write',
      arguments: { filePath: join(botHome, 'projects', PROJECT_A_ID, 'MEMORY.md') },
      agent: { session: { cwd: projA } }
    })
    expect(allowedMemoryWrite).toEqual({ kind: 'allow' })
    expect(downstreamCount).toBe(7)

    // Denied write outside projectRoot via DSH exec.arguments.filePath returns structured deny without calling next().
    const deniedSibling = await runWaterfall({
      name: 'write',
      arguments: { filePath: join(projB, 'escape.txt') },
      agent: { session: { cwd: projA } }
    })
    expect(deniedSibling).toEqual({
      kind: 'deny',
      reason: expect.stringMatching(
        /Orca project-root write guard denied write outside verified project root/
      )
    })
    expect(downstreamCount).toBe(7)

    // Denied traversal write out of projectRoot via relative path against agent.session.cwd.
    const deniedTraversal = await runWaterfall({
      name: 'edit',
      arguments: { filePath: '../proj-b/escape.txt' },
      agent: { session: { cwd: projA } }
    })
    expect(deniedTraversal).toEqual({
      kind: 'deny',
      reason: expect.stringMatching(
        /Orca project-root write guard denied write outside verified project root/
      )
    })
    expect(downstreamCount).toBe(7)

    // Legacy event.input fallback still blocks out-of-root writes.
    const deniedLegacyInput = await runWaterfall({
      tool: { name: 'write_file' },
      input: { path: join(projB, 'legacy-escape.txt') },
      cwd: projA
    })
    expect(deniedLegacyInput).toEqual({
      kind: 'deny',
      reason: expect.stringMatching(
        /Orca project-root write guard denied write outside verified project root/
      )
    })
    expect(downstreamCount).toBe(7)
  })
})
