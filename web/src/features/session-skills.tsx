// What this session's agent can do: the 能力 chip above the composer opens a
// sheet of the skills the agent was actually shown (`session.skills`,
// native/wezdeck-host/session_skills.go), grouped by where they come from; a
// tap puts the agent's native `/name ` or `$name ` in the composer. Web `@`
// suggests skills and optional contacts; native triggers remain available.
// Read on demand; the session poll's `skills_rev` says when to read again.
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { useState } from 'react'

import { Input } from '#/components/ui/input'
import { Sheet } from '#/components/ui/sheet'
import { Button } from '#/components/ui/button'
import { hostRead } from '#/lib/runtime-client'
import { ComposerPicker } from './composer-picker'
import { MatchHighlight } from './match-highlight'
import {
  AGY_COMMANDS,
  CLAUDE_COMMANDS,
  ORIGIN_ORDER,
  completionEntries,
  matchCompletions,
} from './skill-complete'
import type { Completion, SkillOrigin, SkillsReply } from './skill-complete'
import { ListSkeleton } from '#/components/deck/list-skeleton'

export function useSessionSkills(
  id: string,
  rev: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    // rev in the key: a changed list (a skill added, /clear) reads again
    queryKey: ['remote', 'session-skills', id, rev ?? ''],
    enabled: enabled && typeof window !== 'undefined',
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async () =>
      (await hostRead('session.skills', { id })) as SkillsReply,
  })
}

/** the Web `@` list's sections: skills, then repos, then Feishu members */
function completionGroup(item: Completion | undefined) {
  return item?.kind === 'contact' || item?.kind === 'repo' ? item.kind : 'skill'
}

export function useOriginLabels(): Record<SkillOrigin | 'command', string> {
  const { t } = useLingui()
  return {
    wezdeck: t`WezDeck`,
    project: t`This repo`,
    user: t`User`,
    plugin: t`Plugin`,
    builtin: t`Built in`,
    command: t`Command`,
    contact: t`Feishu member`,
    repo: t`Repo`,
  }
}

/** Built-in CLI commands for agents whose slash commands aren't listed as skills */
export function useAgentCommands(agent: string | undefined) {
  const { t } = useLingui()
  if (agent === 'claude') {
    const hints: Record<(typeof CLAUDE_COMMANDS)[number], string> = {
      compact: t`summarise the context`,
      new: t`start a fresh conversation`,
      clear: t`start a fresh conversation`,
      resume: t`pick an earlier one`,
      context: t`context usage`,
      usage: t`cost and limits`,
      model: t`switch the model`,
      rename: t`name this session`,
    }
    return CLAUDE_COMMANDS.map((name) => ({ name, description: hints[name] }))
  }
  if (agent === 'agy') {
    const hints: Record<(typeof AGY_COMMANDS)[number], string> = {
      compact: t`summarise the context`,
      new: t`start a fresh conversation`,
      clear: t`start a fresh conversation`,
      plan: t`outline a plan before editing`,
      model: t`switch the model`,
      config: t`agent settings and execution mode`,
      permissions: t`manage tool permission rules`,
      mcp: t`manage MCP servers`,
      help: t`list available commands`,
    }
    return AGY_COMMANDS.map((name) => ({ name, description: hints[name] }))
  }
  return []
}

/** every entry the composer completes: commands, then skills */
export function useCompletions(reply: SkillsReply | undefined, agent?: string) {
  return completionEntries(reply, useAgentCommands(agent))
}

/**
 * The completion list above the input. Rows are buttons that never take
 * focus (mousedown is prevented), so the caret stays in the textarea while
 * ↑ ↓ move the highlight and Tab / Enter pick.
 */
export function CompletionList({
  items,
  active,
  query = '',
  grouped = false,
  loading = false,
  contactError = false,
  onPick,
}: {
  items: Array<Completion>
  active: number
  query?: string
  grouped?: boolean
  loading?: boolean
  contactError?: boolean
  onPick: (item: Completion) => void
}) {
  const { t } = useLingui()
  const labels = useOriginLabels()
  return (
    <ComposerPicker
      id="composer-completions"
      label={t`Commands, skills, repos and contacts`}
      testId="composer-completions"
      active={active}
    >
      {items.map((item, index) => (
        <div key={`${item.insert}-${index}`} role="presentation">
          {grouped &&
          (index === 0 ||
            completionGroup(item) !== completionGroup(items[index - 1])) ? (
            <div className="px-2.5 pt-1 text-meta text-brand-label">
              {item.kind === 'contact'
                ? t`Feishu members`
                : item.kind === 'repo'
                  ? t`Repos · delegate`
                  : t`Skills`}
            </div>
          ) : null}
          <Button
            variant="plain"
            type="button"
            role="option"
            id={`composer-completion-${index}`}
            aria-selected={index === active}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(item)}
            size="none"
            className={
              item.kind === 'contact'
                ? 'flex min-h-10 w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-control px-2.5 py-1.5 text-left'
                : 'grid min-h-10 w-full gap-0.5 rounded-control px-2.5 py-1.5 text-left'
            }
          >
            {item.kind === 'contact' ? (
              <>
                <span
                  data-contact-name
                  className="min-w-0 max-w-full font-mono text-caption font-medium break-all"
                >
                  <MatchHighlight
                    text={item.display ?? item.insert}
                    query={query}
                  />
                </span>
                {item.contact?.defaultName &&
                item.contact.defaultName !== item.name ? (
                  <span
                    data-contact-default-name
                    className="min-w-0 text-meta break-words text-brand-muted"
                  >
                    <MatchHighlight
                      text={item.contact.defaultName}
                      query={query}
                    />
                  </span>
                ) : null}
                {item.contact?.department ? (
                  <span
                    data-contact-department
                    className="min-w-0 text-meta break-words text-brand-muted"
                  >
                    <MatchHighlight
                      text={item.contact.department}
                      query={query}
                    />
                  </span>
                ) : null}
                {item.contact?.email ? (
                  <span
                    data-contact-email
                    className="min-w-0 text-meta break-all text-brand-label"
                  >
                    <MatchHighlight text={item.contact.email} query={query} />
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <span className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="truncate font-mono text-caption">
                    <MatchHighlight
                      text={item.display ?? item.insert}
                      query={query}
                    />
                  </span>
                  <span className="shrink-0 text-meta text-brand-label">
                    {labels[item.kind]}
                  </span>
                </span>
                {item.description ? (
                  <span className="line-clamp-1 text-meta text-brand-muted">
                    <MatchHighlight text={item.description} query={query} />
                  </span>
                ) : null}
              </>
            )}
          </Button>
        </div>
      ))}
      {loading || contactError ? (
        <div role="status" className="px-2.5 py-2 text-meta text-brand-muted">
          {loading ? t`Searching members…` : t`Members unavailable`}
        </div>
      ) : null}
    </ComposerPicker>
  )
}

/** The 能力 chip in the composer toolbar (styled like its neighbours). */
export function SkillsChip({
  count,
  onOpen,
}: {
  count?: number
  onOpen: () => void
}) {
  const { t } = useLingui()
  return (
    <Button
      variant="plain"
      type="button"
      data-testid="skills-chip"
      aria-haspopup="dialog"
      title={t`Skills this agent was given`}
      onClick={onOpen}
      className="composer-tool inline-flex h-9 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-caption text-brand-muted"
    >
      <Sparkles size={14} aria-hidden />
      {t`Skills`}
      {count ? (
        <span className="text-meta tabular-nums opacity-80">{count}</span>
      ) : null}
    </Button>
  )
}

/** The 能力 sheet: search, then the skills by origin; a tap drafts `/name `. */
export function SkillsSheet({
  open,
  onOpenChange,
  reply,
  error,
  agent,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** session.skills; undefined while loading */
  reply?: SkillsReply
  error?: string
  agent?: string
  onPick: (insert: string) => void
}) {
  const { t } = useLingui()
  const labels = useOriginLabels()
  const [query, setQuery] = useState('')
  const entries = useCompletions(reply, agent)
  const shown = query.trim()
    ? matchCompletions(entries, query.trim(), entries.length)
    : entries
  const groups: Array<SkillOrigin | 'command'> = ['command', ...ORIGIN_ORDER]
  const count = reply?.skills.length ?? 0
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Skills · ${count}`}
      testId="skills-sheet"
    >
      {/* the body has no side padding of its own: px-4 lines the text,
          search and rows up with the title */}
      <div data-testid="skills-body" className="px-4">
        <p className="pb-2 text-caption text-brand-label">
          {t`What this session's agent was given, read from its own record. Tap one to put it in the message; type @ in the message to find a skill.`}
        </p>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t`Search name or description`}
          aria-label={t`Search skills`}
          className="mb-2"
        />
        {error ? (
          <p className="py-6 text-center text-body text-status-error">
            {error}
          </p>
        ) : !reply ? (
          <ListSkeleton rows={4} lines={2} />
        ) : shown.length === 0 ? (
          <p className="py-6 text-center text-caption text-brand-muted">
            {count ? t`Nothing matches` : t`This agent lists no skills yet`}
          </p>
        ) : (
          <div className="grid gap-3 pb-2">
            {groups.map((group) => {
              const rows = shown.filter((item) => item.kind === group)
              if (!rows.length) return null
              return (
                <section key={group} className="grid gap-1.5">
                  <h3 className="text-meta text-brand-label">
                    {labels[group]} · {rows.length}
                  </h3>
                  <ul className="grid gap-1.5">
                    {rows.map((item) => (
                      <li key={item.insert}>
                        <Button
                          variant="plain"
                          type="button"
                          data-skill={item.name}
                          onClick={() => onPick(item.insert)}
                          className="grid w-full gap-0.5 rounded-card bg-brand-surface px-3.5 py-2.5 text-left"
                        >
                          <span className="truncate font-mono text-caption">
                            <MatchHighlight
                              text={item.display ?? item.insert}
                              query={query}
                            />
                          </span>
                          {item.description ? (
                            <span className="line-clamp-3 text-caption text-brand-muted">
                              <MatchHighlight
                                text={item.description}
                                query={query}
                              />
                            </span>
                          ) : null}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </div>
        )}
      </div>
    </Sheet>
  )
}
