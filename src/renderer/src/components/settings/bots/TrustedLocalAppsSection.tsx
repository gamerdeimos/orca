// Settings -> Bots -> Local computer -> Trusted local apps management section.
// Uses transport-verified Desktop Owner IPC (`bots.trustedApps.register|rotateToken|revoke`).
import React, { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Eye, EyeOff, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { errorMessage } from '#shared/errors/error-message'
import { TRUSTED_APP_TOKEN_ENV, type TrustedBotAppSummary } from '#shared/bots/bot-trusted-app'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { toast } from 'sonner'
import { SettingsBadge, SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import {
  SETTINGS_GROUP_BLOCK_CLASS,
  SETTINGS_GROUP_LIST_CLASS
} from '../section-layout/SettingsGroup'
import { TrustedLocalAppDialog } from './TrustedLocalAppDialog'
import {
  listTrustedLocalApps,
  revokeTrustedLocalApp,
  rotateTrustedLocalAppToken,
  type RegisterTrustedLocalAppResult
} from './trusted-local-apps-client'

type IssuedTokenState = {
  appId: string
  displayName: string
  token: string
  reason: 'registered' | 'rotated'
}

export function TrustedLocalAppsSection(): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [apps, setApps] = useState<TrustedBotAppSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busyAppId, setBusyAppId] = useState<string | null>(null)
  const [issuedToken, setIssuedToken] = useState<IssuedTokenState | null>(null)
  const [tokenVisible, setTokenVisible] = useState(false)
  const [copiedToken, setCopiedToken] = useState(false)

  const refreshApps = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const next = await listTrustedLocalApps()
      setApps(next)
    } catch (caught) {
      setLoadError(errorMessage(caught))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void listTrustedLocalApps()
      .then((next) => {
        if (active) {
          setApps(next)
          setLoadError(null)
        }
      })
      .catch((caught: unknown) => {
        if (active) {
          setLoadError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [])

  const handleRegistered = (result: RegisterTrustedLocalAppResult): void => {
    setApps((previous) => {
      const filtered = previous.filter((entry) => entry.appId !== result.app.appId)
      return [...filtered, result.app].sort((a, b) => a.appId.localeCompare(b.appId))
    })
    if (result.appToken) {
      setIssuedToken({
        appId: result.app.appId,
        displayName: result.app.displayName,
        token: result.appToken,
        reason: 'registered'
      })
      setTokenVisible(false)
      setCopiedToken(false)
    }
    toast.success(
      result.status === 'registered'
        ? t('settings.bots.trustedApps.registeredToast', 'Trusted {{name}}.', {
            name: result.app.displayName
          })
        : t('settings.bots.trustedApps.updatedToast', 'Updated {{name}}.', {
            name: result.app.displayName
          })
    )
  }

  const handleRotateToken = async (app: TrustedBotAppSummary): Promise<void> => {
    const yes = await confirm({
      title: t('settings.bots.trustedApps.rotateTitle', 'Rotate token for {{name}}?', {
        name: app.displayName
      }),
      description: t(
        'settings.bots.trustedApps.rotateDescription',
        'The previous capability token stops working immediately. Pass the new token to {{appId}}.',
        { appId: app.appId }
      ),
      confirmLabel: t('settings.bots.trustedApps.rotateConfirm', 'Rotate token')
    })
    if (!yes) {
      return
    }
    setBusyAppId(app.appId)
    try {
      const result = await rotateTrustedLocalAppToken(app.appId)
      setApps((previous) =>
        previous.map((entry) => (entry.appId === result.app.appId ? result.app : entry))
      )
      setIssuedToken({
        appId: result.app.appId,
        displayName: result.app.displayName,
        token: result.appToken,
        reason: 'rotated'
      })
      setTokenVisible(false)
      setCopiedToken(false)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBusyAppId(null)
    }
  }

  const handleRevoke = async (app: TrustedBotAppSummary): Promise<void> => {
    const yes = await confirm({
      title: t('settings.bots.trustedApps.revokeTitle', 'Revoke {{name}}?', {
        name: app.displayName
      }),
      description: t(
        'settings.bots.trustedApps.revokeDescription',
        '{{appId}} can no longer ensure bots automatically. Existing bots and their files stay intact.',
        { appId: app.appId }
      ),
      confirmLabel: t('settings.bots.trustedApps.revokeConfirm', 'Revoke'),
      confirmVariant: 'destructive'
    })
    if (!yes) {
      return
    }
    setBusyAppId(app.appId)
    try {
      await revokeTrustedLocalApp(app.appId)
      setApps((previous) => previous.filter((entry) => entry.appId !== app.appId))
      setIssuedToken((previous) => (previous?.appId === app.appId ? null : previous))
      toast.success(
        t('settings.bots.trustedApps.revokedToast', 'Revoked {{name}}.', {
          name: app.displayName
        })
      )
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBusyAppId(null)
    }
  }

  const handleCopyToken = async (): Promise<void> => {
    if (!issuedToken) {
      return
    }
    try {
      await navigator.clipboard.writeText(issuedToken.token)
      setCopiedToken(true)
      toast.success(t('settings.bots.trustedApps.tokenCopied', 'Capability token copied.'))
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <SettingsSubsectionHeader
          title={t('settings.bots.trustedApps.title', 'Trusted local apps')}
          description={t(
            'settings.bots.trustedApps.description',
            'Local applications approved on this computer to ensure per-project bots within scoped key namespaces and presets.'
          )}
        />
        <Button size="xs" variant="outline" onClick={() => setDialogOpen(true)}>
          <Plus className="size-3.5" />
          {t('settings.bots.trustedApps.add', 'Trust local app')}
        </Button>
      </div>

      {issuedToken ? (
        <SecuritySurface>
          <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <ShieldCheck className="size-3.5 text-foreground" />
                <span>
                  {issuedToken.reason === 'rotated'
                    ? t('settings.bots.trustedApps.tokenRotatedHeading', 'New token for {{name}}', {
                        name: issuedToken.displayName
                      })
                    : t(
                        'settings.bots.trustedApps.tokenIssuedHeading',
                        'Capability token for {{name}}',
                        {
                          name: issuedToken.displayName
                        }
                      )}
                </span>
                <SettingsBadge tone="muted" className="font-mono">
                  {issuedToken.appId}
                </SettingsBadge>
              </div>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setIssuedToken(null)
                  setTokenVisible(false)
                  setCopiedToken(false)
                }}
              >
                {t('settings.bots.trustedApps.dismiss', 'Dismiss')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.bots.trustedApps.tokenOneTimeNotice',
                'Shown once. Orca stores only its SHA-256 hash. Pass it to the app via {{env}} or --app-token-file.',
                { env: TRUSTED_APP_TOKEN_ENV }
              )}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-xs select-all">
                {tokenVisible ? issuedToken.token : '•'.repeat(32)}
              </code>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setTokenVisible((visible) => !visible)}
              >
                {tokenVisible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                {tokenVisible
                  ? t('settings.bots.trustedApps.hideToken', 'Hide')
                  : t('settings.bots.trustedApps.revealToken', 'Reveal')}
              </Button>
              <Button size="xs" onClick={() => void handleCopyToken()}>
                {copiedToken ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copiedToken
                  ? t('settings.bots.trustedApps.copied', 'Copied')
                  : t('settings.bots.trustedApps.copyToken', 'Copy token')}
              </Button>
            </div>
          </div>
        </SecuritySurface>
      ) : null}

      {loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2.5 text-xs">
          <span role="alert" className="text-destructive">
            {loadError}
          </span>
          <Button size="xs" variant="outline" onClick={() => void refreshApps()}>
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : loading ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.bots.trustedApps.loading', 'Loading trusted local apps…')}
        </p>
      ) : apps.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.bots.trustedApps.empty',
            'No trusted local apps yet. Ordinary callers still require in-chat confirmation.'
          )}
        </p>
      ) : (
        <ul className={SETTINGS_GROUP_LIST_CLASS}>
          {apps.map((app) => {
            const busy = busyAppId === app.appId
            return (
              <li
                key={app.appId}
                className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium wrap-anywhere">{app.displayName}</span>
                    <SettingsBadge tone="muted" className="font-mono">
                      {app.appId}
                    </SettingsBadge>
                    {app.defaultAgent ? (
                      <SettingsBadge tone="neutral">
                        {botAgentLabel(app.defaultAgent)}
                      </SettingsBadge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <span>
                      {t('settings.bots.trustedApps.namespacesValue', 'Namespaces: {{value}}', {
                        value: app.allowedNamespaces.join(', ')
                      })}
                    </span>
                    <span>
                      {app.allowedPresetIds?.length
                        ? t('settings.bots.trustedApps.presetsValue', 'Presets: {{value}}', {
                            value: app.allowedPresetIds.join(', ')
                          })
                        : t(
                            'settings.bots.trustedApps.presetsAny',
                            'Presets: any validated bundle'
                          )}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleRotateToken(app)}
                  >
                    <RefreshCw className="size-3.5" />
                    {t('settings.bots.trustedApps.rotate', 'Rotate token')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busy}
                    onClick={() => void handleRevoke(app)}
                  >
                    <Trash2 className="size-3.5" />
                    {t('settings.bots.trustedApps.revoke', 'Revoke')}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <TrustedLocalAppDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onRegistered={handleRegistered}
      />
    </section>
  )
}
