import { useLocale } from '#/lib/locale-context'
import { AgentAvatar } from './agent-avatar'

const sizes = [40, 36, 24] as const
const variants = [
  {
    id: 'status',
    zh: '状态',
    en: 'Status',
    profile: 'claude',
    tone: 'running',
  },
  {
    id: 'unavailable',
    zh: '不可用',
    en: 'Off',
    profile: 'claude',
    unavailable: '',
  },
  { id: 'backend', zh: '后端', en: 'Backend', profile: 'claude_sub2api' },
  {
    id: 'combined',
    zh: '叠加',
    en: 'All',
    profile: 'claude_sub2api',
    tone: 'running',
    unavailable: '',
  },
] as const

export function AgentAvatarDemo() {
  const { locale } = useLocale()
  return (
    <table
      data-testid="agent-avatar-demo"
      className="w-full table-fixed border-collapse text-center"
    >
      <colgroup>
        <col className="w-10" />
        <col span={4} />
      </colgroup>
      <thead>
        <tr className="border-b border-brand-edge text-meta text-brand-muted">
          <th scope="col" className="py-2 font-normal">
            px
          </th>
          {variants.map((variant) => (
            <th key={variant.id} scope="col" className="py-2 font-medium">
              {locale === 'zh' ? variant.zh : variant.en}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sizes.map((size) => (
          <tr
            key={size}
            data-avatar-size={size}
            className="border-b border-brand-edge last:border-0"
          >
            <th
              scope="row"
              className="text-meta font-medium tabular-nums text-brand-muted"
            >
              {size}
            </th>
            {variants.map((variant) => (
              <td
                key={variant.id}
                data-avatar-variant={variant.id}
                className="h-16 align-middle"
              >
                <div className="flex items-center justify-center">
                  <AgentAvatar
                    profile={variant.profile}
                    size={size}
                    tone={'tone' in variant ? variant.tone : undefined}
                    unavailable={
                      'unavailable' in variant ? variant.unavailable : undefined
                    }
                  />
                </div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
