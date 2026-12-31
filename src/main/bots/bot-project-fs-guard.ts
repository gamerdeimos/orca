// Project-root filesystem write-boundary verification and DSH Cordis pre-execute guard generator.
// Resolves canonical realpaths (including non-existent leaf paths via nearest existing ancestor) so
// `..` traversal, Windows drive-case differences, and symlinks/junctions cannot escape projectRoot.
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'

export type ProjectWriteBoundary = {
  projectId: string
  projectRoot: string
  projectMemoryRoot?: string
}

export type ProjectWriteGuardDecision =
  | { allowed: true; resolvedPath: string }
  | { allowed: false; resolvedPath: string; reason: string }

/** Resolves a path's canonical realpath even when the target leaf file/folder does not yet exist. */
export async function resolveCanonicalPathWithMissingTail(
  targetPath: string,
  baseDir?: string
): Promise<string> {
  const absolute =
    baseDir && !isAbsolute(targetPath) ? resolve(baseDir, targetPath) : resolve(targetPath)
  const missingSegments: string[] = []
  let probe = absolute
  for (;;) {
    try {
      const canonical = await realpath(probe)
      return missingSegments.length > 0
        ? join(canonical, ...missingSegments.toReversed())
        : canonical
    } catch {
      const parent = dirname(probe)
      if (parent === probe) {
        return absolute
      }
      const tail = relative(parent, probe)
      missingSegments.push(tail)
      probe = parent
    }
  }
}

/** True when `candidate` is strictly equal to or inside one of `allowedRoots` (case-safe on Windows). */
export function isCanonicalPathWithinRoots(
  candidate: string,
  allowedRoots: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  const normCandidate = normalizeRuntimePathForComparison(candidate)
  for (const root of allowedRoots) {
    const normRoot = normalizeRuntimePathForComparison(root).replace(/[\\/]+$/, '')
    if (!normRoot) {
      continue
    }
    if (normCandidate === normRoot) {
      return true
    }
    if (
      normCandidate.startsWith(`${normRoot}/`) ||
      (platform === 'win32' && normCandidate.startsWith(`${normRoot}\\`))
    ) {
      return true
    }
  }
  return false
}

/** Evaluates whether writing/modifying `targetPath` stays strictly inside projectRoot or partitioned memory. */
export async function evaluateProjectWriteTarget(input: {
  targetPath: string
  baseDir?: string
  projectRoot: string
  projectMemoryRoot?: string
  platform?: NodeJS.Platform
}): Promise<ProjectWriteGuardDecision> {
  const platform = input.platform ?? process.platform
  const resolvedPath = await resolveCanonicalPathWithMissingTail(input.targetPath, input.baseDir)
  const allowedRoots = [await resolveCanonicalPathWithMissingTail(input.projectRoot)]
  if (input.projectMemoryRoot) {
    allowedRoots.push(await resolveCanonicalPathWithMissingTail(input.projectMemoryRoot))
  }
  if (isCanonicalPathWithinRoots(resolvedPath, allowedRoots, platform)) {
    return { allowed: true, resolvedPath }
  }
  return {
    allowed: false,
    resolvedPath,
    reason: `Write path "${resolvedPath}" escapes verified project root "${allowedRoots[0]}"`
  }
}

const PROJECT_ID_LINE_RE = /scoped exclusively to project `([0-9a-f]{64})`/i
const PROJECT_ROOT_LINE_RE = /^- Project root: `([^`]+)`\./m

/** Extracts verified project scope metadata embedded by `formatBotProjectScopeBlock` in bot instructions. */
export function extractProjectWriteBoundaryFromInstructions(
  text: string | null | undefined,
  botHomeDir?: string
): ProjectWriteBoundary | null {
  if (!text) {
    return null
  }
  const idMatch = PROJECT_ID_LINE_RE.exec(text)
  const rootMatch = PROJECT_ROOT_LINE_RE.exec(text)
  if (!idMatch?.[1] || !rootMatch?.[1]) {
    return null
  }
  const projectId = idMatch[1].toLowerCase()
  const projectRoot = rootMatch[1].trim()
  if (!projectRoot) {
    return null
  }
  return {
    projectId,
    projectRoot,
    ...(botHomeDir ? { projectMemoryRoot: join(botHomeDir, 'projects', projectId) } : {})
  }
}

/**
 * Builds the Cordis `tools/pre-execute` JavaScript guard snippet injected into `dsh --profile acp`
 * for dedicated project chats. Blocks write/edit/delete tool calls outside `[projectRoot, projectMemoryRoot]`.
 */
export function buildDshProjectWriteGuardScript(boundary: ProjectWriteBoundary): string {
  const roots = [
    boundary.projectRoot,
    ...(boundary.projectMemoryRoot ? [boundary.projectMemoryRoot] : [])
  ]
  return `
  const orcaAllowedWriteRoots = [
    ...${JSON.stringify(roots)},
    path.resolve(process.cwd(), 'projects', ${JSON.stringify(boundary.projectId)})
  ]
  const orcaWriteToolRe = /(?:^|[_.:-])(write|edit|patch|delete|remove|unlink|mkdir|rename|move|append|save|create|replace)(?:$|[_.:-])/i
  const orcaPathKeys = ['path', 'filePath', 'file_path', 'targetPath', 'target_path', 'destination', 'dest', 'to', 'file', 'filename', 'dir', 'directory']
  const orcaResolveCanonical = (raw, cwd) => {
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd || process.cwd(), raw)
    const tail = []
    let cur = abs
    for (;;) {
      try {
        const real = fs.realpathSync(cur)
        return tail.length ? path.join(real, ...tail.reverse()) : real
      } catch {
        const parent = path.dirname(cur)
        if (parent === cur) return abs
        tail.push(path.relative(parent, cur))
        cur = parent
      }
    }
  }
  const orcaNormPath = (p) => {
    const s = path.resolve(p).replace(/\\\\/g, '/').replace(/\\/+$/, '')
    return process.platform === 'win32' ? s.toLowerCase() : s
  }
  const orcaCanonicalRoots = orcaAllowedWriteRoots.map((r) => orcaNormPath(orcaResolveCanonical(r)))
  const orcaPathAllowed = (raw, cwd) => {
    const norm = orcaNormPath(orcaResolveCanonical(raw, cwd))
    return orcaCanonicalRoots.some((root) => norm === root || norm.startsWith(root + '/'))
  }
  const orcaCollectPaths = (obj, out) => {
    if (!obj || typeof obj !== 'object') return
    if (Array.isArray(obj)) {
      for (const item of obj) orcaCollectPaths(item, out)
      return
    }
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.trim() && orcaPathKeys.includes(k)) {
        out.push(v.trim())
      } else if (v && typeof v === 'object') {
        orcaCollectPaths(v, out)
      }
    }
  }
  ctx.on('agent/created', ({ agent: { session } }) => {
    if (typeof ctx.sandboxPolicy?.registerWritableRoot !== 'function') return
    for (const root of orcaAllowedWriteRoots) {
      try {
        const realRoot = orcaResolveCanonical(root)
        if (fs.existsSync(realRoot) && fs.statSync(realRoot).isDirectory()) {
          ctx.sandboxPolicy.registerWritableRoot(session, realRoot)
        }
      } catch {
        // Ignore optional roots that are not yet present as directories on disk.
      }
    }
  })
  ctx.on('tools/pre-execute', (event, next) => {
    const toolName = String(event?.tool?.name ?? event?.name ?? event?.toolName ?? '')
    if (!orcaWriteToolRe.test(toolName)) return next()
    const candidates = []
    orcaCollectPaths(event?.arguments ?? event?.input ?? event?.args ?? event?.params, candidates)
    const cwd = event?.cwd ?? event?.agent?.session?.cwd ?? event?.session?.cwd ?? process.cwd()
    for (const target of candidates) {
      if (!orcaPathAllowed(target, cwd)) {
        return {
          kind: 'deny',
          reason: 'Orca project-root write guard denied write outside verified project root: ' + target
        }
      }
    }
    return next()
  })
`
}
