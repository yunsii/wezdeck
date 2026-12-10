// The session list while its first read is in flight: only the rows'
// place is a skeleton — the title bar and the 收件箱 / 进行中 / 全部 tabs are
// already drawn (docs/web-ux.md §8) — and its rows take the loaded ones'
// geometry from session-row-geometry and the first section's heading (待处理
// / 进行中 / 已处理) its bar, so the swap moves nothing.
import { useLingui } from '@lingui/react/macro'

import { SkeletonGroup } from '#/components/ui/skeleton'
import { sectionBar } from '#/components/deck/bar'
import { CHAT_ROW_AVATAR, CHAT_ROW_BOX } from './session-row-geometry'

const bar = 'rounded-full bg-brand-deck'

export function SessionListSkeleton() {
  const { t } = useLingui()
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] bg-brand-surface"
      data-testid="session-chats"
    >
      <div
        role="status"
        aria-label={t`Loading…`}
        data-testid="session-skeleton"
        className="bg-brand-surface"
      >
        <SkeletonGroup>
          <div className={sectionBar}>
            <div className="h-3 w-16 rounded-full bg-brand-edge" />
          </div>
          <ul className="chat-list">
            {[0.58, 0.42, 0.5].map((width, index) => (
              <li key={width} className={CHAT_ROW_BOX}>
                <div
                  className="shrink-0 rounded-full bg-brand-deck"
                  style={{ width: CHAT_ROW_AVATAR, height: CHAT_ROW_AVATAR }}
                />
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className={`${bar} h-4 min-w-0`}
                      style={{ width: `${width * 100}%` }}
                    />
                    <div className={`${bar} h-3 w-10 shrink-0`} />
                  </div>
                  <div
                    className={`${bar} h-3 max-w-full`}
                    style={{ width: `${[0.72, 0.55, 0.64][index] * 100}%` }}
                  />
                  {/* the repo line every row now has */}
                  <div className={`${bar} h-2.5 w-20`} />
                </div>
              </li>
            ))}
          </ul>
        </SkeletonGroup>
      </div>
    </div>
  )
}
