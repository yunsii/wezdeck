// A session row's avatar as its repository (the session list's lead since
// 2026-12-10; 交互调试 › 仓库头像 shows it beside the old agent lead): the
// repo's icon (repo_look.go finds it, or repos.json sets it), or its name in
// two lines on a colour fixed by it; the agent's brand bottom-right, its
// backend (Kimi, a gateway) top-right when it is not the family's own
// service, and the turn status top-left as on AgentAvatar. In a mixed list
// the repo is what a glance looks for; most rows were the same Claude mark.
import { X } from 'lucide-react'
import { createContext, useContext, useState } from 'react'

import { cn } from '#/lib/utils'
import { AgentCornerMark, agentAriaLabel } from './agent-avatar'
import type { ChatTone } from './session-chats'

/** what a session row leads with: the repository (the list) or the agent */
export type RowLead = 'agent' | 'repo'
export const RowLeadContext = createContext<RowLead>('repo')
export const useRowLead = () => useContext(RowLeadContext)

export { RepoLooksContext, useRepoLook } from './repo-looks'
export type { RepoLook } from './repo-looks'

// white text holds 4.5:1 on each (checked against #fff)
export const REPO_PALETTE = [
  '#4f46e5',
  '#0f766e',
  '#b45309',
  '#be123c',
  '#7c3aed',
  '#0369a1',
  '#4d7c0f',
  '#a21caf',
]

/** the same colour for a name on every device */
export function repoColor(name: string) {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return REPO_PALETTE[hash % REPO_PALETTE.length]
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

const MAX_LINE = 7

/** a name's words: split at - _ spaces and camelCase humps */
const nameWords = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[-_\s]+/)
    .filter(Boolean)

/**
 * Feishu-style two-line label. CJK: two characters a line (调试验收 → 调试 /
 * 验收). Latin: a word a line (coco-forge → coco / forge, the rest of a
 * longer name after the first word on the second line), up to seven
 * letters each, the type shrunk to fit (repoAvatarFontSize); one word that
 * does not fit one line is halved (Template → Temp / late). Whatever is
 * left over is dropped, no ellipsis (a … took a third of the line).
 * Before 2026-12-10 every line was cut at four letters: coco-forge lost "ge".
 */
export function repoAvatarLines(text: string, size = 48): [string, string] {
  const chars = [...text.trim()]
  const cjk = chars.some((ch) => CJK.test(ch))
  // under 28 px two lines do not fit: one short line (fe1 → fe, 视频 → 视)
  if (size < 28)
    return [
      chars
        .slice(0, cjk ? 1 : 2)
        .join('')
        .trim(),
      '',
    ]
  if (cjk) {
    const line = (from: number) =>
      chars
        .slice(from, from + 2)
        .join('')
        .trim()
    return [line(0), line(2)]
  }
  const words = nameWords(text)
  const [head = '', ...rest] = words
  const clip = (line: string) => [...line].slice(0, MAX_LINE).join('').trim()
  if (head.length > MAX_LINE || (rest.length === 0 && head.length > 6)) {
    const half = Math.min(MAX_LINE, Math.ceil(head.length / 2))
    return [head.slice(0, half), clip(head.slice(half))]
  }
  return [head, clip(rest.join(' '))]
}

/** type size for the lines: the longest fits 82 % of the circle (a Latin
 *  letter ~0.58 em, a CJK one 1 em), never above the usual size or below 8 */
export function repoAvatarFontSize(
  lines: readonly [string, string],
  size: number,
) {
  if (size < 28) return Math.round(size * 0.42)
  const width = (line: string) =>
    [...line].reduce((sum, ch) => sum + (CJK.test(ch) ? 1 : 0.58), 0)
  const widest = Math.max(...lines.map(width), 1)
  const base = Math.max(9, Math.round(size * 0.23))
  return Math.max(8, Math.min(base, Math.floor((size * 0.82) / widest)))
}

/** filled (white on the colour) or outlined (the colour on white), by name */
export function repoAvatarStyle(name: string): 'filled' | 'outlined' {
  let hash = 7
  for (const ch of name) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0
  return hash % 3 === 0 ? 'outlined' : 'filled'
}

const statusColor: Record<Exclude<ChatTone, 'idle'>, string> = {
  running: 'bg-brand-running',
  waiting: 'bg-brand-waiting',
  done: 'bg-brand-done',
  error: 'bg-brand-error',
}

const corner =
  'pointer-events-none absolute inline-grid box-border place-items-center rounded-full border border-(--dot-ring,var(--brand-surface))'

export function RepoAvatar({
  repo,
  icon,
  color,
  text,
  size,
  tone = 'idle',
  agent,
  profile,
  backend,
  unavailable,
}: {
  /** the repo's display name (its alias) */
  repo: string
  /** an image URL (configured, or found in the repo) */
  icon?: string
  /** a configured colour; else one fixed by the name */
  color?: string
  /** a configured label for the circle (no icon); else the name */
  text?: string
  size: number
  tone?: ChatTone | 'error'
  agent?: string
  profile?: string
  backend?: string
  unavailable?: string
}) {
  const [broken, setBroken] = useState(false)
  const dot = Math.min(12, Math.max(10, Math.round(size * 0.25) + 2))
  // larger than AgentAvatar's backend badge: it carries a brand mark now
  const mark = Math.max(14, Math.round(size * 0.375))
  const aria = [
    repo,
    agentAriaLabel(agent, profile, backend),
    unavailable !== undefined ? 'unavailable' : null,
    tone === 'idle' ? null : tone,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span
      role="img"
      aria-label={aria}
      title={aria}
      data-testid="repo-avatar"
      data-repo={repo}
      data-tone={tone === 'idle' ? undefined : tone}
      className="relative inline-flex shrink-0"
      style={{ width: size, height: size }}
    >
      {icon && !broken ? (
        // full-bleed: a maskable app icon fills the circle (its safe zone
        // keeps the mark inside), not an icon floating on a plate
        <img
          src={icon}
          alt=""
          draggable={false}
          onError={() => setBroken(true)}
          className="size-full rounded-full object-cover ring-1 ring-inset ring-black/10"
        />
      ) : (
        <RepoText
          text={text ?? repo}
          color={color ?? repoColor(repo)}
          size={size}
        />
      )}
      {tone !== 'idle' ? (
        <span
          data-testid="chat-status-dot"
          data-corner-badge="status"
          data-tone={tone}
          aria-hidden
          className={cn(corner, '-top-0.5 -left-0.5', statusColor[tone])}
          style={{ width: dot, height: dot }}
        />
      ) : null}
      {unavailable !== undefined ? (
        <span
          data-corner-badge="unavailable"
          aria-hidden
          className={cn(
            corner,
            '-top-0.5 -right-0.5 bg-brand-error text-on-error',
          )}
          style={{ width: dot + 2, height: dot + 2 }}
        >
          <X size={Math.round((dot + 2) * 0.65)} strokeWidth={2.6} />
        </span>
      ) : null}
      {agent || profile ? (
        <AgentCornerMark
          agent={agent}
          profile={profile}
          backend={backend}
          size={mark}
          backendSize={dot + 2}
          hideBackend={unavailable !== undefined}
        />
      ) : null}
    </span>
  )
}

/** the name in two lines inside the circle (Feishu's group avatars) */
function RepoText({
  text,
  color,
  size,
}: {
  text: string
  color: string
  size: number
}) {
  const [first, second] = repoAvatarLines(text, size)
  const outlined = repoAvatarStyle(text) === 'outlined'
  return (
    <span
      data-repo-text={outlined ? 'outlined' : 'filled'}
      className="flex size-full flex-col items-center justify-center overflow-hidden rounded-full font-medium leading-[1.1]"
      style={{
        background: outlined ? 'var(--brand-surface)' : color,
        color: outlined ? color : '#fff',
        boxShadow: outlined ? `inset 0 0 0 1.5px ${color}` : undefined,
        fontSize: repoAvatarFontSize([first, second], size),
      }}
    >
      <span className="whitespace-pre">{first}</span>
      {second ? <span className="whitespace-pre">{second}</span> : null}
    </span>
  )
}
