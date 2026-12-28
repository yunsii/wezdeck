// A conversation's time as the lists show it: clock today, then yesterday,
// weekday, date.
import { useLingui } from '@lingui/react/macro'

import { useLocale } from '#/lib/locale-context'

import {
  chatTimeBucket,
  formatChatClock,
  formatChatDate,
  formatChatWeekday,
} from './chat-time'

export function useChatTimeLabel() {
  const { t } = useLingui()
  const { locale } = useLocale()
  return (ms?: number) => {
    if (!ms) return ''
    const bucket = chatTimeBucket(ms)
    if (bucket === 'today') return formatChatClock(ms, locale)
    if (bucket === 'yesterday') return t`Yesterday`
    if (bucket === 'weekday') return formatChatWeekday(ms, locale)
    return formatChatDate(ms, locale)
  }
}
