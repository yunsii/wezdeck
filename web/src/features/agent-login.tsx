// The Claude subscription login's end: the global banner's line and the
// 登录 rows of 我的 › 智能体 › Claude (host: agent_login.go).
import { useLingui } from '@lingui/react/macro'

import { Field, FieldList } from '#/components/ui/field'
import { useLocale } from '#/lib/locale-context'
import type { AgentLogin } from '#/lib/resource-alerts'

const HOUR = 3_600_000

/** the alert line, from the ms left until the login may end */
export function useLoginLeft() {
  const { t } = useLingui()
  return (left: number, expired = false) => {
    if (expired) return t`Claude login expired. Run /login in a terminal.`
    if (left <= 0)
      return t`Claude login may end any time. Run /login in a terminal.`
    const hours = Math.floor(left / HOUR)
    const days = Math.floor(hours / 24)
    if (hours < 1) return t`Claude login expires in under an hour`
    return hours < 48
      ? t`Claude login expires in ${hours} h`
      : t`Claude login expires in ${days} days`
  }
}

export function LoginFields({ login }: { login: AgentLogin }) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const day = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
  })
  const from = day.format(login.ends_from)
  const until = day.format(login.expires_at)
  return (
    <div
      className="grid gap-1.5"
      data-testid="agent-login"
      data-level={login.level}
    >
      <FieldList>
        <Field
          label={login.level === 'expired' ? t`Expired` : t`Expires`}
          value={
            login.level === 'expired' ? until : t`Between ${from} and ${until}`
          }
        />
      </FieldList>
      <p className="px-1 text-meta text-brand-label">
        {t`Run /login in any Claude session on the host's terminal before the first date. Past it, every Claude session fails.`}
      </p>
    </div>
  )
}
