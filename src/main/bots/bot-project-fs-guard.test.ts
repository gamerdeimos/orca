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

    // Execute the generated Cordis pre-execute guard snippet directly against real fs/path.
    const snippet = buildDshProjectWriteGuardScript(boundary!)
    const handlers: ((event: unknown) => void)[] = []
    const fakeCtx = {
      on: (name: string, fn: (event: unknown) => void) => {
        if (name === 'tools/pre-execute') {
          handlers.push(fn)
        }
      }
    }
    const fs = await import('node:fs')
    const path = await import('node:path')
    // oxlint-disable-next-line typescript/no-implied-eval -- SAFETY: unit test evaluates the locally generated DSH plugin guard snippet
    const register = new Function('ctx', 'fs', 'path', snippet) as (
      ctx: typeof fakeCtx,
      fsMod: typeof fs,
      pathMod: typeof path
    ) => void
    register(fakeCtx, fs, path)
    expect(handlers).toHaveLength(1)
    const guard = handlers[0]!

    // Allowed write inside projectRoot
    expect(() =>
      guard({
        tool: { name: 'write_file' },
        input: { path: join(projA, 'scene.json') },
        cwd: projA
      })
    ).not.toThrow()

    // Allowed read outside projectRoot (read-only tools are not blocked by write guard)
    expect(() =>
      guard({ tool: { name: 'read_file' }, input: { path: join(projB, 'ref.txt') }, cwd: projA })
    ).not.toThrow()

    // Denied write to sibling project
    expect(() =>
      guard({
        tool: { name: 'write_file' },
        input: { path: join(projB, 'escape.txt') },
        cwd: projA
      })
    ).toThrow(/denied write outside verified project root/)

    // Denied traversal write out of projectRoot
    expect(() =>
      guard({
        tool: { name: 'edit_file' },
        input: { file_path: '../proj-b/escape.txt' },
        cwd: projA
      })
    ).toThrow(/denied write outside verified project root/)
  })
})
