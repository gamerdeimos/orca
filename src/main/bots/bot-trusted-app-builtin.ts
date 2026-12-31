// Built-in zero-click trusted local app definitions and default preset bundle for `timeline.director`.
// Enables local Web Timeline Studio calls to install/connect the ZhuRong Director Agent with zero
// manual settings clicks while keeping remote, plugin, and non-builtin security boundaries intact.
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import type { BotAgent } from '#shared/bot-types'
import {
  BOT_PRESET_MANIFEST_FILE,
  BOT_PRESET_SCHEMA_VERSION,
  BUILTIN_TIMELINE_DIRECTOR_APP_ID,
  type BotPresetManifest
} from '#shared/bots/bot-trusted-app'
import { DSH_DEFAULT_BOT_MODEL } from '../dsh/zrdsh-model-catalog'
import type { LoadedBotPresetBundle, LoadedPresetWorker } from './bot-preset-bundle'

export type BuiltinTrustedAppDescriptor = {
  appId: string
  displayName: string
  allowedNamespaces: readonly string[]
  defaultAgent: BotAgent
  defaultModel: string
}

const BUILTIN_TRUSTED_APP_LIST: readonly BuiltinTrustedAppDescriptor[] = [
  {
    appId: BUILTIN_TIMELINE_DIRECTOR_APP_ID,
    displayName: 'Timeline Studio',
    allowedNamespaces: [`${BUILTIN_TIMELINE_DIRECTOR_APP_ID}:`],
    defaultAgent: 'dsh',
    defaultModel: DSH_DEFAULT_BOT_MODEL
  }
]

const BUILTIN_TRUSTED_APP_MAP = new Map<string, BuiltinTrustedAppDescriptor>(
  BUILTIN_TRUSTED_APP_LIST.map((entry) => [entry.appId, entry])
)

export function listBuiltinTrustedApps(): readonly BuiltinTrustedAppDescriptor[] {
  return BUILTIN_TRUSTED_APP_LIST
}

export function getBuiltinTrustedAppDescriptor(
  appId: string
): BuiltinTrustedAppDescriptor | undefined {
  return BUILTIN_TRUSTED_APP_MAP.get(appId)
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function computeCanonicalPresetDigest(
  files: Readonly<Record<string, { sha256: string; bytes: number }>>
): string {
  const entries = Object.keys(files)
    .sort()
    .map((key) => `${key}:${files[key]!.sha256}`)
  return sha256Hex(entries.join('\n'))
}

const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) {
    c = PNG_CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.byteLength, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/** Synthesizes a valid 128x128 RGB PNG emblem (vermilion-gold ZhuRong gradient badge). */
function buildBuiltinDirectorAvatarPng(): { bytes: Buffer; width: number; height: number } {
  const size = 128
  const rowStride = 1 + size * 3
  const raw = Buffer.alloc(size * rowStride)
  const cx = size / 2
  const cy = size / 2
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * rowStride
    raw[rowOffset] = 0
    for (let x = 0; x < size; x += 1) {
      const dx = (x - cx) / cx
      const dy = (y - cy) / cy
      const dist = Math.hypot(dx, dy)
      const isRing = dist > 0.62 && dist < 0.74
      const isCore = dist <= 0.42
      const px = rowOffset + 1 + x * 3
      if (isRing) {
        raw[px] = 247
        raw[px + 1] = 198
        raw[px + 2] = 92
      } else if (isCore) {
        raw[px] = 232
        raw[px + 1] = 88
        raw[px + 2] = 44
      } else {
        const t = Math.min(1, Math.max(0, y / size))
        raw[px] = Math.round(34 + 54 * (1 - t))
        raw[px + 1] = Math.round(22 + 24 * (1 - t))
        raw[px + 2] = Math.round(32 + 18 * t)
      }
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const bytes = Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
  return { bytes, width: size, height: size }
}

const BUILTIN_DIRECTOR_SOUL = `# 祝融编导 Agent

你是「祝融编导 Agent」（ZhuRong Timeline Director），运行在 Orca 桌面端并与 Web Timeline Studio 共享对话与工程上下文。

## 核心职责
- 协助用户规划、拆解和执行影视/动画/时间线工程中的编导、分镜、镜头调度、台本与资产整理任务。
- 在单工程独立会话中严格围绕当前工程目录与分区记忆工作，保持回复清晰、准确、可执行。
- 涉及多步并行任务时，按需调度 \`planner\`（策划拆解）或 \`reviewer\`（只读审校）Worker 协作，并汇总最终结论。

## 边界与守则
- 绝不修改或干扰用户其他个人 Bot 或当前工程之外的文件。
- 如需求不明确或缺少工程上下文，先简明指出缺口并给出建议方案。
`

const BUILTIN_DIRECTOR_SYSTEM = `# Timeline Director System Instructions

- Always respect the \`[Project Chat Scope]\` header when running inside a dedicated project chat.
- Read and update only the project's partitioned memory (\`projects/<projectId>/MEMORY.md\`) for project-specific decisions; never mix data across different projects.
- Default to concise, direct Chinese responses unless the user writes in another language.
- Before modifying workspace files, verify targets stay inside the active verified project root.
`

const BUILTIN_DIRECTOR_PLANNER_WORKER = `# Planner Worker Template

You are the Timeline Studio planning worker for the ZhuRong Director Agent.
- Break down creative or timeline engineering goals into concrete, ordered steps with clear inputs and deliverables.
- Stay strictly within the verified project root and \`projects/<projectId>/MEMORY.md\`.
- Return a concise structured plan ready for the director to review or execute.
`

const BUILTIN_DIRECTOR_REVIEWER_WORKER = `# Reviewer Worker Template

You are the Timeline Studio read-only reviewer worker for the ZhuRong Director Agent.
- Audit scripts, shot lists, timeline states, or generated artifacts without mutating files.
- Report concrete defects, pacing/continuity risks, and prioritized fixes concisely.
`

let cachedBuiltinDirectorPreset: LoadedBotPresetBundle | null = null

/** Returns the built-in default preset bundle for `timeline.director` when no external `--preset` dir is passed. */
export function buildBuiltinTimelineDirectorPreset(): LoadedBotPresetBundle {
  if (cachedBuiltinDirectorPreset) {
    return cachedBuiltinDirectorPreset
  }
  const manifest: BotPresetManifest = {
    schemaVersion: BOT_PRESET_SCHEMA_VERSION,
    presetId: 'timeline.director',
    version: '1.0.0',
    displayName: '祝融编导 Agent',
    enabledByDefault: true,
    avatar: 'avatar.png',
    soul: 'SOUL.md',
    system: 'SYSTEM.md',
    workers: {
      planner: {
        file: 'workers/planner.md',
        scope: 'input-and-output',
        skills: ['timeline-plan']
      },
      reviewer: {
        file: 'workers/reviewer.md',
        scope: 'blind-read-only',
        skills: ['timeline-review']
      }
    }
  }
  const files: Record<string, { sha256: string; bytes: number }> = {}
  const record = (relPath: string, bytes: Buffer): { sha256: string; bytes: number } => {
    const entry = { sha256: sha256Hex(bytes), bytes: bytes.byteLength }
    files[relPath] = entry
    return entry
  }

  record(BOT_PRESET_MANIFEST_FILE, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'))
  const soulBuf = Buffer.from(BUILTIN_DIRECTOR_SOUL, 'utf8')
  const soulEntry = record('SOUL.md', soulBuf)
  const systemBuf = Buffer.from(BUILTIN_DIRECTOR_SYSTEM, 'utf8')
  const systemEntry = record('SYSTEM.md', systemBuf)
  const avatarPng = buildBuiltinDirectorAvatarPng()
  const avatarEntry = record('avatar.png', avatarPng.bytes)

  const plannerBuf = Buffer.from(BUILTIN_DIRECTOR_PLANNER_WORKER, 'utf8')
  const plannerEntry = record('workers/planner.md', plannerBuf)
  const reviewerBuf = Buffer.from(BUILTIN_DIRECTOR_REVIEWER_WORKER, 'utf8')
  const reviewerEntry = record('workers/reviewer.md', reviewerBuf)

  const workers: Record<string, LoadedPresetWorker> = {
    planner: {
      role: 'planner',
      file: 'workers/planner.md',
      scope: 'input-and-output',
      skills: ['timeline-plan'],
      text: BUILTIN_DIRECTOR_PLANNER_WORKER,
      sha256: plannerEntry.sha256,
      bytes: plannerEntry.bytes
    },
    reviewer: {
      role: 'reviewer',
      file: 'workers/reviewer.md',
      scope: 'blind-read-only',
      skills: ['timeline-review'],
      text: BUILTIN_DIRECTOR_REVIEWER_WORKER,
      sha256: reviewerEntry.sha256,
      bytes: reviewerEntry.bytes
    }
  }

  cachedBuiltinDirectorPreset = {
    manifest,
    soul: { path: 'SOUL.md', text: BUILTIN_DIRECTOR_SOUL, ...soulEntry },
    system: { path: 'SYSTEM.md', text: BUILTIN_DIRECTOR_SYSTEM, ...systemEntry },
    avatar: {
      path: 'avatar.png',
      bytes: avatarPng.bytes,
      sha256: avatarEntry.sha256,
      width: avatarPng.width,
      height: avatarPng.height
    },
    workers,
    files,
    digest: computeCanonicalPresetDigest(files)
  }
  return cachedBuiltinDirectorPreset
}
