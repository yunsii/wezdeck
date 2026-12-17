// 我的 › 智能体 › one agent: quota, model, permission mode, availability.
// Every setting is an optimistic write (useProfileWrite): it shows at once
// and rolls back with a toast if the host refuses. Kimi's key is the one
// exception (useSaveState below).
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Hash } from 'lucide-react'
import { useState } from 'react'

import { Segmented } from '#/components/deck/segmented'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Field, FieldList } from '#/components/ui/field'
import { Input } from '#/components/ui/input'
import { SectionHeading } from '#/components/ui/section-heading'
import { hostWrite } from '#/lib/runtime-client'
import type { AgentLogin } from '#/lib/resource-alerts'
import { AgentAvatar } from './agent-avatar'
import { LoginFields } from './agent-login'
import type { AgentProfile, AgentQuota } from './agent-profiles'
import { patchProfile, useProfileWrite } from './agent-profiles'
import { QuotaFields } from './agent-quota-view'
import { AgentRepoPermissions } from './me-agent-repo-permissions'
import { ListSkeleton } from '#/components/deck/list-skeleton'

/** Kimi's key write only: the host derives the masked key, tiers and
 * context budget, so its outcome is not predictable (docs/web-motion.md
 * "Optimistic writes", exceptions) and this one button shows progress. */
function useSaveState() {
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const client = useQueryClient()
  const { t } = useLingui()
  const save = async (action: string, args: Record<string, unknown>) => {
    setSaving(true)
    setMessage('')
    try {
      await hostWrite(action, args)
      setMessage(t`Saved`)
      await client.invalidateQueries({ queryKey: ['remote', 'agent.profiles'] })
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      setSaving(false)
    }
  }
  return { saving, message, save }
}

function Section({
  title,
  testId,
  children,
}: {
  title: string
  testId?: string
  children: React.ReactNode
}) {
  return (
    <section className="mt-6 grid max-w-lg gap-2" data-testid={testId}>
      <SectionHeading className="bg-brand-deck">{title}</SectionHeading>
      {children}
    </section>
  )
}

function KimiStatus({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  if (!profile.configured) return null
  const tiers = [
    profile.opus_model,
    profile.sonnet_model,
    profile.haiku_model,
    profile.fable_model,
    profile.subagent_model,
  ].filter(Boolean)
  const sameTier =
    tiers.length > 0 && tiers.every((value) => value === tiers[0])
  const masked = profile.masked_key
  const rows: Array<[string, string]> = [
    [t`Base URL`, profile.base_url || t`Not set`],
    [t`Login`, masked ? t`API Key · ${masked}` : t`Not configured`],
    [t`Model`, profile.model || t`Not set`],
    [t`Effort`, profile.effort_level || t`Not set`],
    [t`Auto compact`, profile.auto_compact_window || t`Not set`],
    [t`Max context`, profile.max_context_tokens || t`Not set`],
    [
      t`Auto mode server`,
      profile.auto_mode_server === '0'
        ? t`Off (client classifier)`
        : profile.auto_mode_server || t`Not set`,
    ],
  ]
  if (sameTier) rows.push([t`All tiers`, tiers[0] || ''])
  else
    for (const [label, value] of [
      [t`Opus tier`, profile.opus_model],
      [t`Sonnet tier`, profile.sonnet_model],
      [t`Haiku tier`, profile.haiku_model],
      [t`Fable tier`, profile.fable_model],
      [t`Sub-agent`, profile.subagent_model],
    ] as const)
      if (value) rows.push([label, value])
  return (
    <div data-testid="kimi-status">
      <FieldList>
        {rows.map(([label, value]) => (
          <Field key={label} mono label={label} value={value} />
        ))}
      </FieldList>
    </div>
  )
}

function KimiSettings({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  const [token, setToken] = useState('')
  const [model, setModel] = useState(profile.model || 'k3.1-pro')
  const { saving, message, save } = useSaveState()
  return (
    <div className="grid gap-6">
      <KimiStatus profile={profile} />
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save('agent.profile.configure', { token, model }).then((ok) => {
            if (ok) setToken('')
          })
        }}
      >
        <label className="grid gap-1 text-caption text-brand-muted">
          {profile.configured ? t`Replace API key` : t`Kimi API key`}
          <Input
            variant="field"
            type="password"
            autoComplete="new-password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            required={!profile.configured}
            minLength={8}
            placeholder={
              profile.configured ? t`Leave blank to keep current key` : ''
            }
          />
        </label>
        <label className="grid gap-1 text-caption text-brand-muted">
          {t`Model ID`}
          <Input
            variant="field"
            value={model}
            placeholder="k3.1-pro"
            onChange={(event) => setModel(event.target.value)}
            required
          />
        </label>
        <p className="text-meta text-brand-label">
          {t`Saving writes api.kimi.ai/coding/, ANTHROPIC_API_KEY, all Claude tiers, effort=high, and compact/max-context (262144 or 1048576 for [1m]). Restart the Kimi pane for /status to refresh.`}
        </p>
        {message ? (
          <p role="status" className="text-meta text-brand-muted">
            {message}
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={
            saving ||
            (!profile.configured && token.trim().length < 8) ||
            !model.trim()
          }
          className="min-h-11 justify-self-start px-4"
        >
          {saving ? t`Saving…` : t`Save`}
        </Button>
      </form>
    </div>
  )
}

function ModelSettings({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  const write = useProfileWrite()
  const currentModel = profile.model_override || profile.default_model || ''
  const [model, setModel] = useState(currentModel)
  const saveModel = (next: string) =>
    write.mutate({
      action: 'agent.profile.model',
      args: { profile: profile.id, model: next },
      patch: patchProfile(profile.id, { model_override: next }),
      failure: t`Could not save the model`,
    })
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        const next = model.trim()
        saveModel(next)
        if (!next) setModel(profile.default_model || '')
      }}
    >
      <label className="grid gap-1 text-caption text-brand-muted">
        {t`Model ID`}
        <Input
          variant="field"
          value={model}
          placeholder={t`Use CLI default`}
          onChange={(event) => setModel(event.target.value)}
        />
      </label>
      <p className="text-meta text-brand-label">
        {profile.model_override
          ? t`Managed override`
          : profile.default_model
            ? t`CLI default`
            : t`CLI selects automatically`}
      </p>
      {profile.id === 'claude_sub2api' ? (
        <FieldList>
          <Field
            mono
            label={t`Current API key`}
            value={profile.masked_key || t`Not configured`}
          />
        </FieldList>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={model.trim() === currentModel}
          className="min-h-11 px-4"
        >
          {t`Save`}
        </Button>
        {profile.model_override ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 px-4"
            onClick={() => {
              saveModel('')
              setModel(profile.default_model || '')
            }}
          >
            {t`Use CLI default`}
          </Button>
        ) : null}
      </div>
    </form>
  )
}

type PermissionChoice = 'auto' | 'full-access'

/** Per-agent permission mode (agent-profiles/<id>.json "permission"), read
 * by agent-launcher.sh for new launches of this agent; unset is auto. */
function PermissionSettings({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  const write = useProfileWrite()
  const value: PermissionChoice =
    profile.permission === 'full-access' ? 'full-access' : 'auto'
  const claude = profile.id.startsWith('claude')
  const hasFullAccessOverride = Object.values(
    profile.repo_permissions ?? {},
  ).includes('full-access')
  return (
    <div className="grid gap-3" data-testid="agent-permission">
      <Segmented<PermissionChoice>
        label={t`Permission mode`}
        value={value}
        options={[
          { value: 'auto', label: t`Auto` },
          { value: 'full-access', label: t`Full access` },
        ]}
        onChange={(next) => {
          if (next === value) return
          // auto is the default: stored as unset
          const permission = next === 'auto' ? '' : next
          write.mutate({
            action: 'agent.profile.settings',
            args: {
              profile: profile.id,
              note: profile.note || '',
              disabled: Boolean(profile.disabled),
              permission,
            },
            patch: patchProfile(profile.id, { permission }),
            failure: t`Could not save the permission mode`,
          })
        }}
      />
      <p className="text-meta text-brand-label">
        {t`Applies to new conversations. Resuming a conversation keeps the mode it started with.`}
      </p>
      {claude && (value === 'full-access' || hasFullAccessOverride) ? (
        <p
          className="text-meta text-brand-muted"
          data-testid="agent-permission-claude-note"
        >
          {t`Claude asks to accept Bypass Permissions mode once at the terminal. Until it is accepted, the web console cannot send to that session.`}
        </p>
      ) : null}
      <AgentRepoPermissions profile={profile} />
    </div>
  )
}

function ProfileManagement({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  const write = useProfileWrite()
  const [note, setNote] = useState(profile.note || '')
  const save = (fields: { note: string; disabled: boolean }) =>
    write.mutate({
      action: 'agent.profile.settings',
      args: {
        profile: profile.id,
        ...fields,
        permission: profile.permission || '',
      },
      patch: patchProfile(profile.id, fields),
      failure: t`Could not save availability and note`,
    })
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        save({ note: note.trim(), disabled: Boolean(profile.disabled) })
      }}
    >
      <label className="flex min-h-11 items-center gap-2 text-caption text-brand-text">
        <Checkbox
          checked={Boolean(profile.disabled)}
          onCheckedChange={(checked) =>
            save({ note: profile.note || '', disabled: checked === true })
          }
          data-testid="agent-profile-disabled"
        />
        {t`Disable this agent`}
      </label>
      <label className="grid gap-1 text-caption text-brand-muted">
        {t`Note`}
        <Input
          variant="field"
          value={note}
          maxLength={240}
          onChange={(event) => setNote(event.target.value)}
          data-testid="agent-profile-note"
        />
      </label>
      <Button
        type="submit"
        disabled={note.trim() === (profile.note || '')}
        data-testid="agent-profile-settings-save"
        className="min-h-11 justify-self-start px-4"
      >
        {t`Save note`}
      </Button>
    </form>
  )
}

export function AgentDetail({
  profile,
  quota,
  login,
  quotaLoading,
  onCopy,
}: {
  profile: AgentProfile
  quota?: AgentQuota
  login?: AgentLogin
  quotaLoading?: boolean
  onCopy: () => void
}) {
  const { t } = useLingui()
  return (
    <section className="min-h-[24rem] min-w-0 pb-6" data-testid="agent-detail">
      <div className="flex min-h-14 min-w-0 items-center justify-between gap-3 border-b border-brand-edge pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <AgentAvatar
            profile={profile.id}
            size={44}
            unavailable={profile.disabled ? (profile.note ?? '') : undefined}
          />
          <div className="min-w-0">
            <h2 className="truncate text-body font-semibold text-brand-text">
              {profile.label}
            </h2>
            <p className="truncate font-mono text-meta text-brand-label">
              {profile.id}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {profile.disabled ? (
            <span className="text-meta text-brand-muted">{t`Disabled`}</span>
          ) : profile.id === 'claude_kimi' ? (
            <span className="text-meta text-brand-muted">
              {profile.configured ? t`Configured` : t`Not configured`}
            </span>
          ) : null}
          <Button
            variant="plain"
            size="none"
            type="button"
            aria-label={`${t`Copy reference`}: ${profile.label}`}
            title={`${t`Copy reference`} (y)`}
            data-testid="agent-detail-copy-reference"
            onClick={onCopy}
            className="grid size-10 place-items-center rounded-control text-brand-label outline-none hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
          >
            <Hash size={18} aria-hidden />
          </Button>
        </div>
      </div>
      {login ? (
        <Section title={t`Login`}>
          <LoginFields login={login} />
        </Section>
      ) : null}
      <Section title={t`Quota`}>
        {quotaLoading ? (
          <ListSkeleton rows={2} rowClassName="px-1" />
        ) : (
          <QuotaFields id={profile.id} quota={quota} />
        )}
      </Section>
      <Section title={t`Model`}>
        {profile.id === 'claude_kimi' ? (
          <KimiSettings profile={profile} />
        ) : ['claude', 'claude_sub2api', 'codex', 'grok', 'agy'].includes(
            profile.id,
          ) ? (
          <ModelSettings profile={profile} />
        ) : (
          <p className="px-1 text-caption text-brand-muted">{t`Managed in host configuration`}</p>
        )}
      </Section>
      <Section title={t`Permission mode`}>
        <PermissionSettings profile={profile} />
      </Section>
      <Section title={t`Availability and note`}>
        <ProfileManagement profile={profile} />
      </Section>
    </section>
  )
}
