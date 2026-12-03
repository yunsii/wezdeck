// The composer's native and Web `@` completion, plus the 能力 chip and sheet, kept out of
// session-composer.tsx: the hook hands back ready elements and the props the
// textarea needs. Matching and text edits are skill-complete.ts; the list,
// chip and sheet are session-skills.tsx.
import { MountOnOpen } from '#/components/ui/sheet'
import { useEffect, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { insertTokens } from './composer-tokens'
import type { Composer } from './session-composer'
import {
  CompletionList,
  SkillsChip,
  SkillsSheet,
  useCompletions,
  useSessionSkills,
} from './session-skills'
import {
  applyCompletion,
  completionEntries,
  completionQuery,
  matchCompletions,
} from './skill-complete'
import type { Completion, SkillsReply } from './skill-complete'

type ContactCandidate = {
  name: string
  default_name?: string
  email?: string
  department?: string
}

/**
 * Native `/` or `$` completion and Web `@` suggestions. The list shows while the
 * caret is in a trigger token (skill-complete.ts completionQuery) and Esc
 * has not dismissed that token; ↑ ↓ move, Tab / Enter pick, Esc closes.
 */
export function useSkillCompletion(
  composer: Pick<Composer, 'id' | 'text' | 'setText' | 'textareaRef'>,
  session: { agent?: string; skills_rev?: string } | undefined,
  /** 交互调试: this list instead of reading the host */
  sample?: SkillsReply,
  sampleContacts?: Array<ContactCandidate>,
) {
  // "agent" is the reply's placeholder while the agent is unknown
  const agent =
    session?.agent && session.agent !== 'agent' ? session.agent : undefined
  const query = useSessionSkills(
    composer.id,
    session?.skills_rev,
    Boolean(agent) && !sample,
  )
  const reply = sample ?? query.data
  const entries = useCompletions(agent ? reply : undefined, agent)
  const webEntries = agent ? completionEntries(reply, [], '@') : []
  // -1: the input is not focused (no list)
  const [caret, setCaret] = useState(-1)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [sheet, setSheet] = useState(false)
  const nativeToken =
    agent && caret >= 0
      ? completionQuery(composer.text, caret, reply?.trigger || '/')
      : null
  const webToken =
    caret >= 0 ? completionQuery(composer.text, caret, '@') : null
  const webMode =
    webToken !== null &&
    (nativeToken === null || webToken.start >= nativeToken.start)
  const token = webMode ? webToken : nativeToken
  const webQuery = webToken?.query.trim() ?? ''
  const [contactState, setContactState] = useState<{
    query: string
    items: Array<ContactCandidate>
    error?: boolean
  }>({ query: '', items: [] })
  useEffect(() => {
    const search = webMode ? webQuery : ''
    if (search.length < 2 || sampleContacts) return
    let live = true
    const timer = setTimeout(() => {
      void hostRead('contact.suggest', { query: search, locale: 'en_us' })
        .then((response) => {
          if (!live) return
          const result = response as {
            items?: Array<ContactCandidate>
          }
          setContactState({ query: search, items: result.items ?? [] })
        })
        .catch(() => {
          if (live) setContactState({ query: search, items: [], error: true })
        })
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [webMode, webQuery, sampleContacts])
  const contactEntries = (
    sampleContacts ??
    (contactState.query === webQuery ? contactState.items : [])
  ).map((item) => ({
    insert: `@${item.name}`,
    display: `@${item.name}`,
    name: item.name,
    description: [item.default_name, item.department, item.email]
      .filter(Boolean)
      .join(' · '),
    contact: {
      defaultName: item.default_name,
      department: item.department,
      email: item.email,
    },
    kind: 'contact' as const,
  }))
  const tokenId = token
    ? `${webMode ? '@' : reply?.trigger || '/'}:${token.start}:${token.query}`
    : null
  const items =
    token && tokenId !== dismissed
      ? webMode
        ? [
            ...matchCompletions(webEntries, token.query, 5),
            ...contactEntries.slice(0, 5),
          ]
        : matchCompletions(entries, token.query)
      : []
  const contactLoading = Boolean(
    webMode &&
    !sampleContacts &&
    webQuery.length >= 2 &&
    contactState.query !== webQuery,
  )
  const contactError = Boolean(
    webMode && contactState.query === webQuery && contactState.error,
  )
  // a new token (or a new query) starts at the top
  const [lastToken, setLastToken] = useState<string | null>(null)
  if (tokenId !== lastToken) {
    setLastToken(tokenId)
    setActive(0)
  }
  const focusAt = (position: number) =>
    requestAnimationFrame(() => {
      const field = composer.textareaRef.current
      if (!field) return
      field.focus()
      field.setSelectionRange(position, position)
      setCaret(position)
    })
  const pick = (item: Completion, via: string) => {
    if (!token) return
    const next = applyCompletion(composer.text, token.start, caret, item.insert)
    composer.setText(next.text)
    trace('skill-complete', {
      ...(item.kind === 'contact' ? {} : { name: item.name }),
      kind: item.kind,
      via,
    })
    focusAt(next.caret)
  }
  const dismiss = () => setDismissed(tokenId)
  /** a tap in the sheet: at the caret (or the start), spaced like a token */
  const draft = (insert: string) => {
    const text = composer.textareaRef.current?.value ?? composer.text
    const at = caret >= 0 ? caret : text.trim() ? text.length : 0
    const next = insertTokens(text, at, [insert])
    composer.setText(next.text)
    setSheet(false)
    trace('skill-complete', { name: insert, via: 'sheet' })
    focusAt(next.caret)
  }
  const key = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!items.length) return false
    if (
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return false
    const move = (step: number) => {
      event.preventDefault()
      setActive((index) => (index + step + items.length) % items.length)
    }
    switch (event.key) {
      case 'ArrowDown':
        move(1)
        return true
      case 'ArrowUp':
        move(-1)
        return true
      case 'Tab':
      case 'Enter': {
        if (event.shiftKey) return false
        event.preventDefault()
        pick(
          items[Math.min(active, items.length - 1)],
          event.key === 'Tab' ? 'tab' : 'enter',
        )
        return true
      }
      case 'Escape':
        event.preventDefault()
        dismiss()
        return true
      default:
        return false
    }
  }
  const open = items.length > 0 || contactLoading || contactError
  const selected = Math.min(active, items.length - 1)
  const track = (position: number | null) => setCaret(position ?? -1)
  return {
    key,
    dismiss,
    /** the textarea's combobox state and caret tracking */
    inputProps: {
      role: open ? 'combobox' : undefined,
      'aria-expanded': open ? true : undefined,
      'aria-controls': open ? 'composer-completions' : undefined,
      'aria-activedescendant':
        open && selected >= 0 ? `composer-completion-${selected}` : undefined,
      onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) =>
        track(event.currentTarget.selectionStart),
      onBlur: () => track(null),
    },
    /** after setText in onChange */
    track,
    list: open ? (
      <CompletionList
        items={items}
        active={selected}
        query={token?.query ?? ''}
        grouped={webMode}
        loading={contactLoading}
        contactError={contactError}
        onPick={(item) => pick(item, 'tap')}
      />
    ) : null,
    chip: agent ? (
      <SkillsChip count={reply?.skills.length} onOpen={() => setSheet(true)} />
    ) : null,
    openSkills: () => setSheet(true),
    hasSkills: Boolean(agent),
    sheet: agent ? (
      <MountOnOpen open={sheet}>
        <SkillsSheet
          open={sheet}
          onOpenChange={setSheet}
          reply={reply}
          error={query.error?.message}
          agent={agent}
          onPick={draft}
        />
      </MountOnOpen>
    ) : null,
  }
}
