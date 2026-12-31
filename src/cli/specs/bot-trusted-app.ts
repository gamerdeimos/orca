import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_TRUSTED_APP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'trusted-app', 'list'],
    summary: 'List trusted local applications authorized to ensure per-project bots',
    usage: 'orca bot trusted-app list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Enrollment, token rotation, and revocation are desktop-owner-only operations (`bots.trustedApps.register|rotateToken|revoke`).'
    ]
  },
  {
    path: ['bot', 'ensure'],
    summary:
      'Idempotently create or look up a per-project bot for an enrolled trusted application, with verified preset loading and session/worker mapping receipt',
    usage:
      'orca bot ensure --app <app-id> --external-key <key> [--app-token-file <path>] [--preset <dir>] [--preset-digest <sha256>] [--name <name>] [--agent <agent>] [--model <model-id>] [--project-id <id>] [--project-name <name>] [--no-home-chat] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'preset',
      'preset-digest',
      'name',
      'agent',
      'model',
      'project-id',
      'project-name',
      'no-home-chat'
    ],
    booleanFlags: ['no-home-chat'],
    notes: [
      'Requires an enrolled trusted application capability token via ORCA_TRUSTED_APP_TOKEN or --app-token-file <path>. Ordinary callers must continue using `orca bot create --offer`.',
      'Lookup is strictly by (--app, --external-key), never by bot title or folder name. Repeated calls return the existing bot without overwriting SOUL.md, SYSTEM.md, MEMORY.md, avatar, workers, or chats.',
      'When --preset <dir> is passed, Orca validates manifest.json, SOUL.md, optional SYSTEM.md, avatar PNG, and worker templates before creating anything, and returns a structured load receipt with SHA-256 checksums and Home Chat / worker mappings.'
    ]
  },
  {
    path: ['bot', 'binding', 'show'],
    summary:
      'Inspect a bound project bot, its preset load receipt, and live Home Chat / worker mappings shared with Orca desktop',
    usage:
      'orca bot binding show (--app <app-id> --external-key <key> | --bot <id|name>) [--ensure-home-chat] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app', 'external-key', 'bot', 'ensure-home-chat'],
    booleanFlags: ['ensure-home-chat']
  },
  {
    path: ['bot', 'binding', 'list'],
    summary: 'List all externally bound project bots, optionally filtered by trusted app id',
    usage: 'orca bot binding list [--app <app-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app']
  },
  {
    path: ['bot', 'project', 'show'],
    summary:
      'Inspect a dedicated non-Home project chat binding, isolation status, project root verification, and project-scoped workers',
    usage:
      'orca bot project show --app <app-id> --external-key <key> --project-id <64hex> [--bot <bot-id>] [--app-token-file <path>] [--environment local] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app', 'external-key', 'app-token-file', 'bot', 'project-id'],
    notes: [
      'Requires trusted-app capability token via ORCA_TRUSTED_APP_TOKEN or --app-token-file <path>.',
      'Returns bound:false with generation:0 when the project is not yet bound.'
    ]
  },
  {
    path: ['bot', 'project', 'ensure'],
    summary:
      'Idempotently create or look up a dedicated non-Home project chat with partitioned memory and verified project root identity',
    usage:
      'orca bot project ensure --app <app-id> --external-key <key> --project-id <64hex> [--bot <bot-id>] [--app-token-file <path>] [--project-root <dir>] [--project-name <name>] [--agent <agent>] [--model <model-id>] [--replace] [--retry-request <id>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'project-root',
      'project-name',
      'agent',
      'model',
      'replace',
      'retry-request'
    ],
    booleanFlags: ['replace'],
    notes: [
      'Always creates a dedicated non-Home chat sharing the native record between Orca desktop and Web.',
      'Pass --replace to open a new generation while preserving prior generation chat history untouched.'
    ]
  },
  {
    path: ['bot', 'project', 'read'],
    summary: 'Read paginated journal history for a fenced dedicated project chat',
    usage:
      'orca bot project read --app <app-id> --external-key <key> --project-id <64hex> --chat <chat-id> --generation <n> [--bot <bot-id>] [--app-token-file <path>] [--direction tail|before|after|older|newer] [--cursor <epoch:seq>] [--limit <1..200>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'chat',
      'generation',
      'direction',
      'cursor',
      'limit'
    ]
  },
  {
    path: ['bot', 'project', 'send'],
    summary:
      'Send a message into a fenced dedicated project chat after verifying project root identity',
    usage:
      'orca bot project send --app <app-id> --external-key <key> --project-id <64hex> --chat <chat-id> --generation <n> (--text <msg> | --text-file <path|->) [--bot <bot-id>] [--app-token-file <path>] [--client-message-id <id>] [--retry-request <id>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'chat',
      'generation',
      'text',
      'text-file',
      'client-message-id',
      'retry-request'
    ]
  },
  {
    path: ['bot', 'project', 'worker-start'],
    summary:
      'Dispatch a concurrent native worker bound to a fenced project chat after verifying project root identity',
    usage:
      'orca bot project worker-start --app <app-id> --external-key <key> --project-id <64hex> --chat <chat-id> --generation <n> (--spec <text> | --spec-file <path|->) [--bot <bot-id>] [--app-token-file <path>] [--role <role>] [--agent <agent>] [--model <model-id>] [--effort <level>] [--task-title <title>] [--run <run-id>] [--retry-request <id>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'chat',
      'generation',
      'spec',
      'spec-file',
      'role',
      'agent',
      'model',
      'effort',
      'task-title',
      'run',
      'retry-request'
    ]
  },
  {
    path: ['bot', 'project', 'worker-read'],
    summary:
      'Read scoped worker status, transcript pointer, and journal history for a project worker',
    usage:
      'orca bot project worker-read --app <app-id> --external-key <key> --project-id <64hex> --chat <chat-id> --generation <n> --dispatch <dispatch-id> [--bot <bot-id>] [--app-token-file <path>] [--direction tail|before|after|older|newer] [--cursor <epoch:seq>] [--limit <1..200>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'chat',
      'generation',
      'dispatch',
      'direction',
      'cursor',
      'limit'
    ]
  },
  {
    path: ['bot', 'project', 'stop'],
    summary:
      'Stop exactly one project worker (--target worker --dispatch <id>) or cancel only the project chat turn (--target chat)',
    usage:
      'orca bot project stop --app <app-id> --external-key <key> --project-id <64hex> --chat <chat-id> --generation <n> --target worker|chat [--dispatch <dispatch-id>] [--bot <bot-id>] [--app-token-file <path>] [--retry-request <id>] [--environment local] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'bot',
      'project-id',
      'chat',
      'generation',
      'target',
      'dispatch',
      'retry-request'
    ],
    notes: [
      'When --target worker, --dispatch is strictly required and never falls back to cancelling the whole chat.'
    ]
  }
]
