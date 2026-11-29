import { useLingui } from '@lingui/react/macro'
import { z } from 'zod'

import { Disclosure } from '#/components/ui/disclosure'
import { SectionHeading } from '#/components/ui/section-heading'
import { useLocale } from '#/lib/locale-context'

export const outputScopeSchema = z.object({
  ok: z.boolean(),
  roots: z.array(z.string()).nullable(),
  include_remote_hosts: z.array(z.string()).nullable(),
  authors: z.array(z.string()).nullable(),
  exclude_repos: z.array(z.string()).nullable(),
  exclude_repo_globs: z.array(z.string()).nullable(),
  exclude_path_globs: z.array(z.string()).nullable(),
  repos_scanned: z.number(),
  repos_with_activity: z.number(),
  configured: z.boolean(),
})

type OutputScope = z.infer<typeof outputScopeSchema>

function ScopeRule({
  label,
  values,
}: {
  label: string
  values: Array<string> | null
}) {
  const { t } = useLingui()
  return (
    <div className="grid min-w-0 gap-1 border-b border-brand-edge py-2 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-caption text-brand-muted">{label}</dt>
      <dd className="min-w-0 text-caption text-brand-text">
        {values === null ? (
          t({ message: 'Not recorded in this snapshot' })
        ) : values.length ? (
          <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
            {values.map((value) => (
              <li key={value} className="min-w-0 break-all font-mono">
                {value}
              </li>
            ))}
          </ul>
        ) : (
          t({ message: 'None' })
        )}
      </dd>
    </div>
  )
}

export function OutputRules({ scope }: { scope: OutputScope | null }) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const number = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')

  return (
    <section className="grid min-w-0 gap-3" data-testid="habit-output-rules">
      <SectionHeading>{t({ message: 'Output rules' })}</SectionHeading>
      {scope ? (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-brand-muted">
            <span>
              {t({ message: 'Repositories scanned' })}{' '}
              <strong className="font-semibold text-brand-text">
                {number.format(scope.repos_scanned)}
              </strong>
            </span>
            <span>
              {t({ message: 'With commits' })}{' '}
              <strong className="font-semibold text-brand-text">
                {number.format(scope.repos_with_activity)}
              </strong>
            </span>
            <span>
              {scope.configured
                ? t({ message: 'Local configuration' })
                : t({ message: 'Built-in defaults' })}
            </span>
          </div>
          {scope.ok ? null : (
            <p className="text-caption text-brand-waiting">
              {t({ message: 'Output collection failed for this period.' })}
            </p>
          )}
          <dl className="min-w-0">
            <ScopeRule
              label={t({ message: 'Scan roots' })}
              values={scope.roots}
            />
            <ScopeRule
              label={t({ message: 'Origin hosts' })}
              values={scope.include_remote_hosts}
            />
            <ScopeRule
              label={t({ message: 'Git authors' })}
              values={scope.authors}
            />
            <ScopeRule
              label={t({ message: 'Excluded repositories' })}
              values={scope.exclude_repos}
            />
            <ScopeRule
              label={t({ message: 'Repository patterns' })}
              values={scope.exclude_repo_globs}
            />
          </dl>
          <Disclosure
            title={
              t({ message: 'Excluded paths' }) +
              ' (' +
              (scope.exclude_path_globs?.length ?? 0) +
              ')'
            }
            triggerClassName="border-b border-brand-edge text-caption font-medium text-brand-text"
          >
            <dl className="min-w-0">
              <ScopeRule
                label={t({ message: 'Excluded paths' })}
                values={scope.exclude_path_globs}
              />
            </dl>
          </Disclosure>
        </>
      ) : (
        <p className="text-caption text-brand-muted">
          {t({ message: 'No output rules recorded for this period.' })}
        </p>
      )}
    </section>
  )
}
