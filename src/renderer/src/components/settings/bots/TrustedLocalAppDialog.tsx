// Desktop-owner consent dialog for registering a trusted local app via `bots.trustedApps.register`.
import React, { useId, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { BOT_AGENTS, type BotAgent } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  registerTrustedLocalApp,
  validateTrustedLocalAppDraft,
  type RegisterTrustedLocalAppResult
} from './trusted-local-apps-client'

const HOST_DEFAULT_AGENT_VALUE = '__host_default__'

type TrustedLocalAppDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRegistered: (result: RegisterTrustedLocalAppResult) => void
}

export function TrustedLocalAppDialog({
  open,
  onOpenChange,
  onRegistered
}: TrustedLocalAppDialogProps): React.JSX.Element {
  const t = useTranslate()
  const appIdInputId = useId()
  const displayNameInputId = useId()
  const namespacesInputId = useId()
  const presetsInputId = useId()
  const agentSelectId = useId()
  const errorId = useId()

  const [appId, setAppId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [allowedNamespacesRaw, setAllowedNamespacesRaw] = useState('')
  const [allowedPresetIdsRaw, setAllowedPresetIdsRaw] = useState('')
  const [defaultAgent, setDefaultAgent] = useState<BotAgent | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const resetForm = (): void => {
    setAppId('')
    setDisplayName('')
    setAllowedNamespacesRaw('')
    setAllowedPresetIdsRaw('')
    setDefaultAgent('')
    setFieldError(null)
    setSubmitError(null)
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen && !submitting) {
      resetForm()
    }
    if (!submitting) {
      onOpenChange(nextOpen)
    }
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitting) {
      return
    }
    const validation = validateTrustedLocalAppDraft({
      appId,
      displayName,
      allowedNamespacesRaw,
      allowedPresetIdsRaw,
      defaultAgent
    })
    if (!validation.ok) {
      setFieldError({ field: validation.field, message: validation.message })
      setSubmitError(null)
      return
    }
    setFieldError(null)
    setSubmitError(null)
    setSubmitting(true)
    try {
      const result = await registerTrustedLocalApp(validation.input)
      resetForm()
      onRegistered(result)
      onOpenChange(false)
    } catch (caught) {
      setSubmitError(errorMessage(caught))
    } finally {
      setSubmitting(false)
    }
  }

  const effectiveNamespaceHint = appId.trim() ? `${appId.trim()}:` : 'wts-timeline:'

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent surface="security" size="form" scrollable>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ShieldCheck className="size-4 text-muted-foreground" />
              {t('settings.bots.trustedApps.dialogTitle', 'Trust a local app')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.bots.trustedApps.dialogDescription',
              'Grant a local desktop application a scoped capability token to ensure per-project bots on this computer without repeated confirmation prompts. You can rotate or revoke access at any time.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
        >
          <div className="space-y-1.5">
            <Label htmlFor={appIdInputId}>
              {t('settings.bots.trustedApps.appIdLabel', 'App ID')}
            </Label>
            <Input
              id={appIdInputId}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="wts-timeline"
              value={appId}
              aria-invalid={fieldError?.field === 'appId'}
              aria-describedby={fieldError?.field === 'appId' ? errorId : undefined}
              variant="code"
              onChange={(event) => {
                setFieldError(null)
                setAppId(event.target.value)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={displayNameInputId}>
              {t('settings.bots.trustedApps.displayNameLabel', 'Display name')}
            </Label>
            <Input
              id={displayNameInputId}
              autoComplete="off"
              placeholder="Timeline Studio"
              value={displayName}
              aria-invalid={fieldError?.field === 'displayName'}
              aria-describedby={fieldError?.field === 'displayName' ? errorId : undefined}
              onChange={(event) => {
                setFieldError(null)
                setDisplayName(event.target.value)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={namespacesInputId}>
              {t('settings.bots.trustedApps.namespacesLabel', 'Allowed key namespaces')}
            </Label>
            <Input
              id={namespacesInputId}
              autoComplete="off"
              spellCheck={false}
              placeholder={effectiveNamespaceHint}
              value={allowedNamespacesRaw}
              aria-invalid={fieldError?.field === 'allowedNamespaces'}
              aria-describedby={fieldError?.field === 'allowedNamespaces' ? errorId : undefined}
              variant="code"
              onChange={(event) => {
                setFieldError(null)
                setAllowedNamespacesRaw(event.target.value)
              }}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.bots.trustedApps.namespacesHint',
                'Comma-separated external-key prefixes. Leave blank to default to {{prefix}}.',
                { prefix: effectiveNamespaceHint }
              )}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={presetsInputId}>
              {t('settings.bots.trustedApps.presetsLabel', 'Allowed preset IDs (optional)')}
            </Label>
            <Input
              id={presetsInputId}
              autoComplete="off"
              spellCheck={false}
              placeholder="director-bot"
              value={allowedPresetIdsRaw}
              aria-invalid={fieldError?.field === 'allowedPresetIds'}
              aria-describedby={fieldError?.field === 'allowedPresetIds' ? errorId : undefined}
              variant="code"
              onChange={(event) => {
                setFieldError(null)
                setAllowedPresetIdsRaw(event.target.value)
              }}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.bots.trustedApps.presetsHint',
                'Comma-separated preset IDs this app may load. Leave blank to allow any validated preset bundle.'
              )}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={agentSelectId}>
              {t('settings.bots.trustedApps.defaultAgentLabel', 'Default agent (optional)')}
            </Label>
            <Select
              value={defaultAgent || HOST_DEFAULT_AGENT_VALUE}
              onValueChange={(value) =>
                setDefaultAgent(value === HOST_DEFAULT_AGENT_VALUE ? '' : (value as BotAgent))
              }
            >
              <SelectTrigger id={agentSelectId} size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={HOST_DEFAULT_AGENT_VALUE}>
                  {t('settings.bots.trustedApps.hostDefaultAgent', 'Host default')}
                </SelectItem>
                {BOT_AGENTS.map((agent) => (
                  <SelectItem key={agent} value={agent}>
                    {botAgentLabel(agent)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {fieldError || submitError ? (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {fieldError?.message ?? submitError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting
                ? t('settings.bots.trustedApps.trusting', 'Trusting…')
                : t('settings.bots.trustedApps.trustAction', 'Trust app')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
