import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { Bot } from '#shared/bot-types'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_TRUSTED_APP_METHODS } from '../runtime/rpc/methods/bots-trusted-apps'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import type * as StructuredLineageModule from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type * as BotChatSessionModule from './chats/bot-chat-session'
import { BotController } from './core/bot-controller'
import { BotProjectChatStore, botProjectChatsFile } from './bot-project-chat-store'
import { TrustedBotAppStore, trustedBotAppsFile } from './bot-trusted-app-store'
import { botSessionPreamble } from './turns/bot-preamble'
import { localBotHomeFilesystem } from './workspaces/bot-home'

const PROJECT_A_ID = 'a'.repeat(64)
const PROJECT_B_ID = 'b'.repeat(64)

const {
  mockRecords,
  mockStartSessionCalls,
  mockHistory,
  mockCancel,
  mockSendToSession,
  mockStartWorker,
  mockStopWorker
} = vi.hoisted(() => ({
  mockRecords: new Map<
    string,
    {
      sessionId: string
      location: { workspaceId: string; executionHostId: typeof LOCAL_EXECUTION_HOST_ID }
      provider: string
      updatedAt: number
      conversationName?: string
      providerHandleChain: unknown[]
      lease: { runtimeFence: number }
    }
  >(),
  mockStartSessionCalls: [] as {
    botAgent: string
    agent?: string
    model?: string
    userConversationName?: string
  }[],
  mockHistory: vi.fn(),
  mockCancel: vi.fn(),
  mockSendToSession: vi.fn(),
  mockStartWorker: vi.fn(),
  mockStopWorker: vi.fn()
}))

let nextSessionSuffix = 1

function mintTestSessionId(): string {
  const n = (nextSessionSuffix++).toString(16).padStart(12, '0')
  return `44444444-4444-4444-8444-${n}`
}

vi.mock(
  '../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  async (orig) => {
    const actual = await orig<typeof StructuredLineageModule>()
    return {
      ...actual,
      readAgentSessionRecordStore: () => ({
        getRecord: (id: string) => mockRecords.get(id) ?? null,
        getConversation: (id: string) => mockRecords.get(id) ?? null,
        listRecords: () => [...mockRecords.values()],
        listRecordsInWorkspace: (workspaceId: string) =>
          [...mockRecords.values()].filter((entry) => entry.location.workspaceId === workspaceId)
      })
    }
  }
)

vi.mock('./chats/bot-chat-session', async (orig) => {
  const actual = await orig<typeof BotChatSessionModule>()
  return {
    ...actual,
    startBotSession: async (
      _runtime: unknown,
      bot: Bot,
      input: { userConversationName?: string; agent?: string; model?: string }
    ) => {
      const sessionId = mintTestSessionId()
      mockStartSessionCalls.push({
        botAgent: bot.agent,
        agent: input.agent,
        model: input.model,
        userConversationName: input.userConversationName
      })
      mockRecords.set(sessionId, {
        sessionId,
        location: {
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
          executionHostId: LOCAL_EXECUTION_HOST_ID
        },
        provider: input.agent ?? bot.agent,
        updatedAt: Date.now(),
        conversationName: input.userConversationName ?? 'Project',
        providerHandleChain: [],
        lease: { runtimeFence: 1 }
      })
      return sessionId
    },
    requireStructuredHost: async () => ({
      history: mockHistory,
      deps: {
        store: {
          getRecord: (id: string) => mockRecords.get(id) ?? null
        }
      },
      mutations: {
        cancel: mockCancel
      }
    }),
    runtimeBotChats: (runtime: { parts: { bots: { records: BotController } } }) => ({
      ensure: async (botId: string) => {
        const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
        if (!bot) {
          throw new Error('bot_not_found')
        }
        if (bot.chatSessionId && mockRecords.has(bot.chatSessionId)) {
          return bot.chatSessionId
        }
        const sessionId = mintTestSessionId()
        mockRecords.set(sessionId, {
          sessionId,
          location: {
            workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
            executionHostId: LOCAL_EXECUTION_HOST_ID
          },
          provider: bot.agent,
          updatedAt: Date.now(),
          conversationName: 'Home',
          providerHandleChain: [],
          lease: { runtimeFence: 1 }
        })
        await runtime.parts.bots.records.setHome(bot.id, 'owner', { sessionId, agent: bot.agent })
        return sessionId
      },
      sendToSession: mockSendToSession
    })
  }
})

vi.mock('../runtime/rpc/methods/orchestration/worker/worker-start-method', () => ({
  startWorker: (...args: unknown[]) => mockStartWorker(...args)
}))

vi.mock('../runtime/rpc/methods/orchestration/worker/worker-stop', () => ({
  stopWorkerAndHelpers: (...args: unknown[]) => mockStopWorker(...args)
}))

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected object, got ${typeof value}`)
  }
  return Object.fromEntries(Object.entries(value))
}

async function makeFixture() {
  const root = await makeTempDir('orca-project-chat-')
  const botsRoot = join(root, 'bots')
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  let bots: Bot[] = []
  let groups: ProjectGroup[] = []
  let workspaces: FolderWorkspace[] = []
  let nextId = 1
  const store = {
    getBots: () => bots,
    getBotsIncludingPending: () => bots,
    saveBot: (...saved: Bot[]) => {
      const byId = new Map(saved.map((entry) => [entry.id, entry]))
      bots = bots.map((entry) => byId.get(entry.id) ?? entry)
      for (const entry of saved) {
        if (!bots.some((existing) => existing.id === entry.id)) {
          bots.push(entry)
        }
      }
    },
    removeBot: (target: Pick<Bot, 'id' | 'hostId'>) => {
      bots = bots.filter((entry) => entry.id !== target.id || entry.hostId !== target.hostId)
      return true
    },
    getProjectGroups: () => groups,
    createProjectGroup: (input: { name: string; parentPath: string }): ProjectGroup => {
      const created: ProjectGroup = {
        id: `pg-${nextId++}`,
        name: input.name,
        parentPath: input.parentPath,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      groups.push(created)
      return created
    },
    getFolderWorkspaces: () => workspaces,
    updateFolderWorkspace: (id: string, updates: Partial<FolderWorkspace>) => {
      workspaces = workspaces.map((entry) => (entry.id === id ? { ...entry, ...updates } : entry))
    },
    flushPendingOrThrowAsync: async () => {},
    getSettings: () => ({ botsEnabled: true })
  }
  const controller = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements RuntimeStore subset used by BotController
    getStore: () => store as never,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (input): Promise<FolderWorkspace> => {
      const created: FolderWorkspace = {
        id: `fw-${nextId++}`,
        name: input.name,
        folderPath: input.folderPath,
        projectGroupId: input.projectGroupId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      workspaces.push(created)
      return created
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(root, 'slack-icons'),
    shareRolesFile: () => join(root, 'share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  const trustedApps = new TrustedBotAppStore(() => trustedBotAppsFile(root))
  const projectChats = new BotProjectChatStore(() => botProjectChatsFile(root))
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    parts: {
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'test-runtime' },
      bots: {
        records: controller,
        trustedApps,
        projectChats,
        getServedProfileId: () => 'profile-test-1',
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null, isBackgroundRun: () => false }
      },
      orchestration: { getOrchestrationDb: () => db },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      events: { notifyMcpServersChanged: () => {} }
    }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements OrcaRuntime parts exercised by project-chat RPC methods
    runtime: runtime as never,
    methods: [...BOT_TRUSTED_APP_METHODS]
  })
  let reqId = 1
  const callRpc = (
    method: string,
    params: Record<string, unknown>,
    caller = LOCAL_CLI_RPC_CALLER
  ) => dispatcher.dispatch({ id: String(reqId++), authToken: 'local', method, params }, { caller })
  return { root, botsRoot, db, controller, projectChats, dispatcher, callRpc }
}

afterEach(async () => {
  mockRecords.clear()
  mockStartSessionCalls.length = 0
  mockHistory.mockReset()
  mockCancel.mockReset()
  mockSendToSession.mockReset()
  mockStartWorker.mockReset()
  mockStopWorker.mockReset()
  nextSessionSuffix = 1
  while (openDbs.length > 0) {
    openDbs.pop()!.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('bots.trustedApps project-chat isolation, root identity, and exact stop', () => {
  it('partitions preamble MEMORY.md per project without leaking root or sibling project memory', async () => {
    const root = await makeTempDir('orca-preamble-iso-')
    await mkdir(join(root, 'projects', PROJECT_A_ID), { recursive: true })
    await mkdir(join(root, 'projects', PROJECT_B_ID), { recursive: true })
    await writeFile(join(root, 'SOUL.md'), '# Shared Director\n')
    await writeFile(join(root, 'MEMORY.md'), 'ROOT_SECRET_NOTE\n')
    await writeFile(join(root, 'projects', PROJECT_A_ID, 'MEMORY.md'), 'PROJECT_A_ONLY_FACT\n')
    await writeFile(join(root, 'projects', PROJECT_B_ID, 'MEMORY.md'), 'PROJECT_B_ONLY_FACT\n')

    const bot = {
      name: 'Zhurong Director',
      agent: 'claude' as const,
      folderWorkspaceId: 'fw-shared',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }
    const workspaceId = folderWorkspaceKey('fw-shared')
    const preambleA = await botSessionPreamble(
      [bot],
      { workspaceId, launchDirectory: root },
      localBotHomeFilesystem,
      undefined,
      { projectId: PROJECT_A_ID, projectName: 'Project A' }
    )
    const preambleB = await botSessionPreamble(
      [bot],
      { workspaceId, launchDirectory: root },
      localBotHomeFilesystem,
      undefined,
      { projectId: PROJECT_B_ID, projectName: 'Project B' }
    )
    expect(preambleA).toContain('PROJECT_A_ONLY_FACT')
    expect(preambleA).not.toContain('ROOT_SECRET_NOTE')
    expect(preambleA).not.toContain('PROJECT_B_ONLY_FACT')
    expect(preambleA).toContain('## Project Scope')

    expect(preambleB).toContain('PROJECT_B_ONLY_FACT')
    expect(preambleB).not.toContain('PROJECT_A_ONLY_FACT')
    expect(preambleB).not.toContain('ROOT_SECRET_NOTE')
  })

  it('enforces auth, dedicated non-Home binding, root identity rename/reuse checks, generation fence, and exact worker stop', async () => {
    const { root, db, controller, callRpc } = await makeFixture()
    const projectADir = join(root, 'work', 'proj-a')
    const projectARenamedDir = join(root, 'work', 'proj-a-renamed')
    const projectBDir = join(root, 'work', 'proj-b')
    await mkdir(projectADir, { recursive: true })
    await mkdir(projectBDir, { recursive: true })

    // Register trusted app as desktop owner.
    const reg = await callRpc(
      'bots.trustedApps.register',
      {
        appId: 'timeline.director',
        displayName: 'Timeline Director',
        allowedNamespaces: ['timeline.director:']
      },
      DESKTOP_RPC_CALLER
    )
    expect(reg.ok).toBe(true)
    const appToken = String(asObject(reg.ok ? reg.result : null).appToken)
    const base = { appId: 'timeline.director', appToken, externalKey: 'timeline.director:shared' }

    // Ensure shared bot and create an unrelated manual official bot (no externalBinding).
    const ensuredBot = await callRpc('bots.trustedApps.ensureBot', {
      ...base,
      name: 'Zhurong Director'
    })
    expect(ensuredBot.ok).toBe(true)
    const sharedBot = asObject(asObject(ensuredBot.ok ? ensuredBot.result : null).bot)
    const sharedBotId = String(sharedBot.id)
    const sharedBotHomeChatId = String(sharedBot.chatSessionId)
    const manualBot = await controller.create({ name: 'Manual Official Bot', agent: 'claude' })

    // 1. Unauthenticated show fails; manually selected official bot without externalBinding is refused.
    const badAuth = await callRpc('bots.trustedApps.inspectProjectChat', {
      appId: 'timeline.director',
      appToken: `orca_app_${'0'.repeat(64)}`,
      externalKey: 'timeline.director:shared',
      projectId: PROJECT_A_ID
    })
    expect(badAuth.ok).toBe(false)
    if (!badAuth.ok) {
      expect(badAuth.error.code).toBe('trusted_app_unauthorized')
    }

    const manualBotDenied = await callRpc('bots.trustedApps.inspectProjectChat', {
      ...base,
      botId: manualBot.id,
      projectId: PROJECT_A_ID
    })
    expect(manualBotDenied.ok).toBe(false)
    if (!manualBotDenied.ok) {
      expect(manualBotDenied.error.code).toBe('project_chat_scope_denied')
    }

    // 2. Unbound show returns bound:false, generation:0.
    const unbound = await callRpc('bots.trustedApps.inspectProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID
    })
    expect(unbound.ok).toBe(true)
    if (unbound.ok) {
      expect(unbound.result).toMatchObject({
        bound: false,
        profileId: 'profile-test-1',
        botId: sharedBotId,
        projectId: PROJECT_A_ID,
        chatId: null,
        sessionId: null,
        generation: 0,
        isolated: false,
        routeIsolated: false,
        memoryIsolated: false,
        projectRootVerified: false,
        isolationGaps: ['project_chat_not_bound'],
        workers: []
      })
    }

    // 3. Ensure Project A creates dedicated non-Home chat with verified root identity and honest isolated:false.
    const ensureA1 = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      projectRoot: projectADir,
      projectName: 'Alpha'
    })
    expect(ensureA1.ok).toBe(true)
    const resA1 = asObject(ensureA1.ok ? ensureA1.result : null)
    const chatA1 = String(resA1.chatId)
    expect(chatA1).not.toBe(sharedBotHomeChatId)
    expect(isOrcaSessionId(chatA1)).toBe(true)
    expect(resA1).toMatchObject({
      bound: true,
      generation: 1,
      closed: false,
      isolated: false,
      routeIsolated: true,
      memoryIsolated: true,
      projectRootVerified: true,
      isolationGaps: ['project_root_fs_sandbox_not_enforced']
    })
    const rootIdentityA1 = asObject(resA1.projectRootIdentity)
    expect(rootIdentityA1.status).toBe('verified')
    expect(typeof rootIdentityA1.dev).toBe('string')
    expect(typeof rootIdentityA1.ino).toBe('string')
    expect(typeof rootIdentityA1.pathSha256).toBe('string')

    // 4. Project B attempting to reuse Project A's directory path/inode is refused.
    const reuseDenied = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_B_ID,
      projectRoot: projectADir
    })
    expect(reuseDenied.ok).toBe(false)
    if (!reuseDenied.ok) {
      expect(reuseDenied.error.code).toBe('project_chat_scope_denied')
    }

    // 5. Same-volume rename of Project A keeps exact chatId and generation while updating pathSha256.
    await rename(projectADir, projectARenamedDir)
    const ensureARenamed = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      projectRoot: projectARenamedDir
    })
    expect(ensureARenamed.ok).toBe(true)
    const resARenamed = asObject(ensureARenamed.ok ? ensureARenamed.result : null)
    expect(resARenamed.chatId).toBe(chatA1)
    expect(resARenamed.generation).toBe(1)
    expect(resARenamed.projectRootVerified).toBe(true)
    expect(asObject(resARenamed.projectRootIdentity).pathSha256).not.toBe(rootIdentityA1.pathSha256)

    // 6. Bind Project B cleanly on its own directory and seed a worker under Project A only.
    const ensureB = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_B_ID,
      projectRoot: projectBDir
    })
    expect(ensureB.ok).toBe(true)
    const chatB1 = String(asObject(ensureB.ok ? ensureB.result : null).chatId)
    expect(chatB1).not.toBe(chatA1)

    const runA = db.runs.createRun({
      objective: 'Project A worker',
      coordinatorHandle: `orca_session_id:${chatA1}`,
      coordinatorPaneKey: null
    })
    const taskA = db.tasks.createTask({ runId: runA.id, spec: 'Do A work' })
    const dispatchA = db.dispatches.createDispatchContext({
      taskId: taskA.id,
      assigneeHandle: 'worker-a',
      creator: {
        kind: 'terminal',
        handle: `orca_session_id:${chatA1}`,
        ...(isOrcaSessionId(chatA1) ? { orcaSessionId: chatA1 } : {})
      },
      maxDepth: 4
    })

    // Cross-project worker read & stop from Project B against Project A's dispatch must be refused.
    const crossRead = await callRpc('bots.trustedApps.readProjectWorker', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_B_ID,
      chatId: chatB1,
      generation: 1,
      dispatchId: dispatchA.id
    })
    expect(crossRead.ok).toBe(false)
    if (!crossRead.ok) {
      expect(crossRead.error.code).toBe('project_chat_scope_denied')
    }

    // Exact stop --target worker without dispatchId is rejected at param schema (never cancels whole chat).
    const badStop = await callRpc('bots.trustedApps.stopProjectWorker', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1,
      target: 'worker'
    })
    expect(badStop.ok).toBe(false)

    // Deleting Project A's directory blocks tool-triggering send and worker-start, while read/stop remain safe.
    await rm(projectARenamedDir, { recursive: true, force: true })
    const blockedSend = await callRpc('bots.trustedApps.sendProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1,
      text: 'Should be refused because root is missing'
    })
    expect(blockedSend.ok).toBe(false)
    if (!blockedSend.ok) {
      expect(blockedSend.error.code).toBe('project_chat_scope_denied')
    }
    expect(mockSendToSession).not.toHaveBeenCalled()

    const blockedWorkerStart = await callRpc('bots.trustedApps.startProjectWorker', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1,
      spec: 'Should be refused because root is missing'
    })
    expect(blockedWorkerStart.ok).toBe(false)
    if (!blockedWorkerStart.ok) {
      expect(blockedWorkerStart.error.code).toBe('project_chat_scope_denied')
    }
    expect(mockStartWorker).not.toHaveBeenCalled()

    mockHistory.mockResolvedValueOnce({
      ok: true,
      page: {
        items: [],
        window: { oldest: null, newest: null, nextCursor: { epoch: 'ep-1', sequence: 0 } },
        hasOlder: false,
        hasNewer: false
      }
    })
    const safeReadWhileMissing = await callRpc('bots.trustedApps.readProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1
    })
    expect(safeReadWhileMissing.ok).toBe(true)
    if (safeReadWhileMissing.ok) {
      expect(safeReadWhileMissing.result).toMatchObject({
        projectRootVerified: false,
        projectRootIdentity: { status: 'missing' },
        nextCursor: 'ep-1:0',
        hasMore: false
      })
    }

    mockStopWorker.mockResolvedValueOnce({
      dispatchId: dispatchA.id,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'terminated'
    })
    const validWorkerStop = await callRpc('bots.trustedApps.stopProjectWorker', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1,
      target: 'worker',
      dispatchId: dispatchA.id
    })
    expect(validWorkerStop.ok).toBe(true)
    if (validWorkerStop.ok) {
      expect(validWorkerStop.result).toMatchObject({
        target: 'worker',
        dispatchId: dispatchA.id,
        state: 'stopped',
        confirmed: true,
        unknown: false
      })
    }

    // 7. --replace advances generation to 2; old generation 1 fails with project_chat_generation_stale while preserving old chat record.
    await mkdir(projectARenamedDir, { recursive: true })
    const replaceA = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      projectRoot: projectARenamedDir,
      replace: true
    })
    expect(replaceA.ok).toBe(true)
    const resA2 = asObject(replaceA.ok ? replaceA.result : null)
    expect(resA2.generation).toBe(2)
    expect(resA2.chatId).not.toBe(chatA1)
    expect(mockRecords.has(chatA1)).toBe(true)

    const staleGenRead = await callRpc('bots.trustedApps.readProjectChat', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: chatA1,
      generation: 1
    })
    expect(staleGenRead.ok).toBe(false)
    if (!staleGenRead.ok) {
      expect(staleGenRead.error.code).toBe('project_chat_generation_stale')
    }

    // Chat-target stop cancels only active turn of current generation with sparesListedTasks:true.
    mockCancel.mockResolvedValueOnce({ ok: true, value: { cancelled: true } })
    const chatStop = await callRpc('bots.trustedApps.stopProjectWorker', {
      ...base,
      botId: sharedBotId,
      projectId: PROJECT_A_ID,
      chatId: String(resA2.chatId),
      generation: 2,
      target: 'chat'
    })
    expect(chatStop.ok).toBe(true)
    if (chatStop.ok) {
      expect(chatStop.result).toMatchObject({
        target: 'chat',
        dispatchId: null,
        state: 'cancelled',
        confirmed: true,
        unknown: false
      })
    }
    expect(mockCancel).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        envelope: expect.objectContaining({
          sessionId: String(resA2.chatId),
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId: String(resA2.chatId),
            fields: {}
          })
        })
      }),
      { sparesListedTasks: true }
    )
  })

  it('supports dsh bot ensure, project ensure with default Neon model, fenced send, and worker-start --agent dsh --model', async () => {
    const { root, callRpc } = await makeFixture()
    const projectADir = join(root, 'work', 'dsh-proj-a')
    await mkdir(projectADir, { recursive: true })

    const reg = await callRpc(
      'bots.trustedApps.register',
      {
        appId: 'timeline.director',
        displayName: 'Timeline Director',
        allowedNamespaces: ['timeline.director:']
      },
      DESKTOP_RPC_CALLER
    )
    expect(reg.ok).toBe(true)
    const appToken = String(asObject(reg.ok ? reg.result : null).appToken)
    const base = { appId: 'timeline.director', appToken, externalKey: 'timeline.director:shared' }

    const ensuredBot = await callRpc('bots.trustedApps.ensureBot', {
      ...base,
      name: '祝融AI Timeline编导',
      agent: 'dsh'
    })
    expect(ensuredBot.ok).toBe(true)
    const botId = String(asObject(asObject(ensuredBot.ok ? ensuredBot.result : null).bot).id)

    const ensuredChat = await callRpc('bots.trustedApps.ensureProjectChat', {
      ...base,
      botId,
      projectId: PROJECT_A_ID,
      projectRoot: projectADir,
      projectName: 'Alpha',
      agent: 'dsh'
    })
    expect(ensuredChat.ok).toBe(true)
    const chatRes = asObject(ensuredChat.ok ? ensuredChat.result : null)
    const chatId = String(chatRes.chatId)
    expect(chatRes).toMatchObject({
      bound: true,
      generation: 1,
      isolated: false,
      routeIsolated: true,
      memoryIsolated: true,
      projectRootVerified: true,
      fsSandbox: { level: 'dsh-tool-guard', osKernelEnforced: false },
      isolationGaps: ['project_root_fs_sandbox_not_enforced']
    })
    expect(mockStartSessionCalls.at(-1)).toMatchObject({
      botAgent: 'dsh',
      agent: 'dsh',
      model: 'leihuo_ai_gemini/gemini-4-neon'
    })

    mockSendToSession.mockResolvedValueOnce({ outcome: { kind: 'sent' }, fingerprint: 'fp-1' })
    const sent = await callRpc('bots.trustedApps.sendProjectChat', {
      ...base,
      botId,
      projectId: PROJECT_A_ID,
      chatId,
      generation: 1,
      text: 'Break down scene 1'
    })
    expect(sent.ok).toBe(true)
    expect(mockSendToSession).toHaveBeenCalledWith(botId, chatId, 'Break down scene 1', undefined)

    mockStartWorker.mockResolvedValueOnce({
      dispatchId: 'ctx_dsh_worker_1',
      taskId: 'task_dsh_1',
      runId: 'run_dsh_1',
      state: 'starting',
      launch: {
        effective: {
          agent: 'dsh',
          model: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
          effort: 'high'
        }
      },
      server: { environmentId: 'local' }
    })
    const started = await callRpc('bots.trustedApps.startProjectWorker', {
      ...base,
      botId,
      projectId: PROJECT_A_ID,
      chatId,
      generation: 1,
      spec: 'Run shot breakdown',
      agent: 'dsh',
      model: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
      effort: 'high'
    })
    expect(started.ok).toBe(true)
    if (started.ok) {
      expect(started.result).toMatchObject({
        dispatchId: 'ctx_dsh_worker_1',
        agent: 'dsh',
        model: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
        effort: 'high'
      })
    }
    expect(mockStartWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'dsh',
        model: 'leihuo_ai_openai/gpt-6.3-astra-privacy-risk',
        effort: 'high',
        worktree: 'current'
      }),
      expect.anything()
    )
  })
})
