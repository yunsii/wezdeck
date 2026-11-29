import {
  Check,
  CircleAlert,
  Info,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'

const icons = {
  info: Info,
  syncing: RefreshCw,
  success: Check,
  warning: TriangleAlert,
  error: CircleAlert,
}

export function NoticeIcon({ tone }: { tone: keyof typeof icons }) {
  const Icon = icons[tone]
  return (
    <Icon aria-hidden size={16} data-tone={tone} className="deck-notice-icon" />
  )
}
