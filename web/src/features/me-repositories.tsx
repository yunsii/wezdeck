import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { FolderGit2 } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Select } from '#/components/ui/select'
import { hostWrite } from '#/lib/runtime-client'
import { AgentAvatar } from './agent-avatar'
import { agentProfileLabel, useAgentProfiles } from './agent-profiles'
import type { AgentProfile } from './agent-profiles'
import { useDeviceState } from './device-state'
import { useRepositories } from './repo-agent-settings'
import type { Repository } from './repo-agent-settings'
import { ListSkeleton } from '#/components/deck/list-skeleton'

function RepositoryRow({
  repo,
  profiles,
  writable,
  selected,
  onSelected,
  onSaved,
}: {
  repo: Repository
  profiles: Array<AgentProfile>
  writable: boolean
  selected: boolean
  onSelected: (selected: boolean) => void
  onSaved: () => Promise<unknown>
}) {
  const { t } = useLingui()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const options = profiles
    .filter((profile) => !profile.disabled || profile.id === repo.agent_profile)
    .map((profile) => ({
      value: profile.id,
      label: profile.disabled
        ? `${profile.label} (${t`Disabled`})`
        : profile.label,
      icon: <AgentAvatar profile={profile.id} size={24} />,
      disabled:
        profile.disabled ||
        (profile.id === 'claude_kimi' && !profile.configured),
    }))
  const selectedProfile =
    repo.agent_source === 'repo' ? repo.agent_profile || '' : ''
  const systemProfile = repo.system_agent_profile || ''
  const profileName = (id: string) => agentProfileLabel(profiles, id)
  const save = async (profile: string) => {
    setSaving(true)
    setError('')
    try {
      await hostWrite('repo.agent.set', { repo: repo.root, profile })
      await onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 border-b border-brand-edge px-3 py-3 md:grid-cols-[auto_minmax(0,1fr)_minmax(13rem,18rem)] md:items-center md:gap-4">
      <Checkbox
        aria-label={`${t`Select repository`} ${repo.label}`}
        checked={selected}
        onCheckedChange={(checked) => onSelected(checked === true)}
        disabled={!writable}
      />
      <div className="flex min-w-0 items-center gap-2.5">
        <FolderGit2
          size={20}
          className="shrink-0 text-brand-label"
          aria-hidden
        />
        <div className="min-w-0">
          <div className="truncate text-body font-medium text-brand-text">
            {repo.label}
          </div>
          <div
            className="truncate font-mono text-meta text-brand-label"
            title={repo.root}
          >
            {repo.root}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-caption text-brand-muted">
            <AgentAvatar profile={repo.agent_profile} size={18} />
            <span>{profileName(repo.agent_profile || '')}</span>
            <span>
              ·{' '}
              {repo.agent_source === 'repo'
                ? t`Repository default`
                : t`System default`}
            </span>
          </div>
        </div>
      </div>
      <div className="col-start-2 grid gap-1 md:col-start-3">
        <Select
          aria-label={`${repo.label} · ${t`Default agent`}`}
          size="lg"
          value={selectedProfile}
          disabled={saving || !writable}
          onValueChange={(value) => void save(value)}
          options={[
            {
              value: '',
              label: systemProfile
                ? `${t`System default`} · ${profileName(systemProfile)}`
                : t`System default unavailable`,
              disabled: !systemProfile,
              icon: <AgentAvatar profile={systemProfile} size={24} />,
            },
            ...options,
          ]}
        />
        {error ? (
          <p role="alert" className="text-meta text-status-error">
            {error}
          </p>
        ) : null}
      </div>
    </li>
  )
}

export function RepositoriesPage() {
  const { t } = useLingui()
  const repos = useRepositories()
  const profiles = useAgentProfiles()
  const device = useDeviceState()
  const client = useQueryClient()
  const [selectedRepos, setSelectedRepos] = useState<Array<string>>([])
  const [bulkProfile, setBulkProfile] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const listed = repos.data?.repos ?? []
  const selected = selectedRepos.filter((root) =>
    listed.some((repo) => repo.root === root),
  )
  const writable = device.state === 'approved' && !repos.data?.settings_error
  const systemProfile =
    listed[0]?.system_agent_profile || profiles.data?.default || ''
  const options = (profiles.data?.profiles ?? [])
    .filter((profile) => !profile.disabled)
    .map((profile) => ({
      value: profile.id,
      label: profile.label,
      icon: <AgentAvatar profile={profile.id} size={24} />,
      disabled: profile.id === 'claude_kimi' && !profile.configured,
    }))
  const applyBulk = async () => {
    if (!writable || selected.length === 0) return
    setSaving(true)
    setError('')
    try {
      await hostWrite('repo.agent.set', {
        repos: selected,
        profile: bulkProfile,
      })
      await client.invalidateQueries({ queryKey: ['remote', 'repos'] })
      setSelectedRepos([])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }
  if (repos.isError)
    return (
      <p
        role="alert"
        className="text-caption text-status-error"
      >{t`Could not read repositories.`}</p>
    )
  return (
    <div data-testid="repositories-page" className="min-w-0">
      {repos.data?.settings_error ? (
        <p role="alert" className="px-3 pb-3 text-caption text-status-error">
          {t`Repository agent settings could not be read on the host. Saving is unavailable.`}
        </p>
      ) : null}
      <p className="px-3 pb-3 text-caption text-brand-muted">
        {t`New sessions use each repository's agent, or the system default when none is set.`}
      </p>
      {listed.length > 0 ? (
        <div className="grid gap-2 border-t border-brand-edge px-3 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
          <label className="flex items-center gap-2 text-caption text-brand-text">
            <Checkbox
              checked={selected.length === listed.length}
              onCheckedChange={(checked) =>
                setSelectedRepos(
                  checked === true ? listed.map((repo) => repo.root) : [],
                )
              }
              disabled={!writable || saving}
            />
            {t`Select all`}
          </label>
          <Select
            aria-label={t`Agent for selected repositories`}
            value={bulkProfile}
            disabled={!writable || saving || selected.length === 0}
            onValueChange={setBulkProfile}
            options={[
              {
                value: '',
                label: `${t`System default`} · ${agentProfileLabel(profiles.data?.profiles ?? [], systemProfile)}`,
                icon: <AgentAvatar profile={systemProfile} size={24} />,
              },
              ...options,
            ]}
          />
          <Button
            type="button"
            size="sm"
            disabled={!writable || saving || selected.length === 0}
            onClick={() => void applyBulk()}
          >
            {t`Apply to selected`} ({selected.length})
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="px-3 pb-2 text-meta text-status-error">
          {error}
        </p>
      ) : null}
      <ul className="border-t border-brand-edge bg-brand-surface">
        {listed.map((repo) => (
          <RepositoryRow
            key={repo.root}
            repo={repo}
            profiles={profiles.data?.profiles ?? []}
            writable={writable && !saving}
            selected={selected.includes(repo.root)}
            onSelected={(checked) =>
              setSelectedRepos((previous) =>
                checked
                  ? [...previous, repo.root]
                  : previous.filter((root) => root !== repo.root),
              )
            }
            onSaved={() =>
              client.invalidateQueries({ queryKey: ['remote', 'repos'] })
            }
          />
        ))}
      </ul>
      {repos.isLoading ? <ListSkeleton rows={3} lead="icon" lines={2} /> : null}
      {repos.data?.repos.length === 0 ? (
        <p className="px-3 py-4 text-caption text-brand-muted">{t`No repositories yet`}</p>
      ) : null}
    </div>
  )
}
