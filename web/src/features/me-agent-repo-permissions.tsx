// Per-repository permission overrides scoped to one agent profile
// (agent-profiles/<id>.json "repo_permissions"). Scoped per agent so enabling
// full-access for Agy on a repository never spills onto Claude/Codex sessions.
import { useLingui } from '@lingui/react/macro'
import { FolderGit2, X } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { ListGroup, ListRow } from '#/components/ui/list-group'
import { Select } from '#/components/ui/select'
import type { AgentProfile } from './agent-profiles'
import { patchProfileRepoPermission, useProfileWrite } from './agent-profiles'
import { useRepositories } from './repo-agent-settings'

type RepoPermissionValue = '' | 'auto' | 'full-access'

export function AgentRepoPermissions({ profile }: { profile: AgentProfile }) {
  const { t } = useLingui()
  const repos = useRepositories()
  const write = useProfileWrite()
  const listed = repos.data?.repos ?? []
  const overrides: Partial<Record<string, 'auto' | 'full-access'>> =
    profile.repo_permissions ?? {}
  const knownRoots = new Set(listed.map((repo) => repo.root))
  const orphanOverrides = Object.entries(overrides).filter(
    (entry): entry is [string, 'auto' | 'full-access'] =>
      !knownRoots.has(entry[0]) && Boolean(entry[1]),
  )
  const overrideCount = Object.keys(overrides).length
  const profileLabel = profile.label
  const defaultLabel =
    profile.permission === 'full-access' ? t`Full access` : t`Auto`

  const saveRepo = (repo: string, permission: RepoPermissionValue) => {
    const current = overrides[repo] ?? ''
    if (permission === current) return
    write.mutate({
      action: 'agent.profile.settings',
      args: {
        profile: profile.id,
        note: profile.note || '',
        disabled: Boolean(profile.disabled),
        permission: profile.permission || '',
        repo_permission: { repo, permission },
      },
      patch: patchProfileRepoPermission(profile.id, repo, permission),
      failure: t`Could not save repository permission`,
    })
  }

  if (listed.length === 0 && orphanOverrides.length === 0) return null

  return (
    <div className="mt-2 grid gap-2" data-testid="agent-repo-permissions">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <span className="text-caption font-medium text-brand-text">
          {t`Per-repository overrides`}
        </span>
        {overrideCount > 0 ? (
          <span
            className="text-meta text-brand-muted"
            data-testid="agent-repo-permissions-count"
          >
            {t`${overrideCount} overridden`}
          </span>
        ) : null}
      </div>
      <p className="px-1 text-meta text-brand-label">
        {t`Only applies to ${profileLabel} in that repository; other agents in the same repository keep their own settings.`}
      </p>
      <ListGroup inset="3rem">
        {listed.map((repo) => {
          const current: RepoPermissionValue = overrides[repo.root] ?? ''
          return (
            <ListRow
              key={repo.root}
              data-repo-permission={repo.root}
              icon={<FolderGit2 size={18} aria-hidden />}
              title={repo.label}
              detail={
                current === 'full-access'
                  ? t`Override · Full access`
                  : current === 'auto'
                    ? t`Override · Auto`
                    : undefined
              }
              trailing={
                <Select
                  aria-label={`${repo.label} · ${t`Permission mode`}`}
                  className="w-40"
                  value={current}
                  onValueChange={(next) =>
                    saveRepo(repo.root, next as RepoPermissionValue)
                  }
                  options={[
                    {
                      value: '',
                      label: t`Default · ${defaultLabel}`,
                    },
                    { value: 'auto', label: t`Auto` },
                    { value: 'full-access', label: t`Full access` },
                  ]}
                />
              }
            />
          )
        })}
        {orphanOverrides.map(([root, perm]) => (
          <ListRow
            key={root}
            data-repo-permission={root}
            icon={<FolderGit2 size={18} aria-hidden />}
            title={root}
            detail={
              perm === 'full-access'
                ? t`Override · Full access`
                : t`Override · Auto`
            }
            trailing={
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`${t`Clear`} ${root}`}
                onClick={() => saveRepo(root, '')}
              >
                <X size={14} aria-hidden />
                {t`Clear`}
              </Button>
            }
          />
        ))}
      </ListGroup>
    </div>
  )
}
