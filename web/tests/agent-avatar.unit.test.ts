import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  AgentAvatar,
  agentFamily,
  agentProfileBadge,
} from '#/features/agent-avatar'

describe('agentFamily', () => {
  it('uses the live agent when known', () => {
    expect(agentFamily('claude', 'claude_kimi')).toBe('claude')
    expect(agentFamily('codex', '')).toBe('codex')
    expect(agentFamily('grok.real', '')).toBe('grok')
    expect(agentFamily('agy', '')).toBe('agy')
  })
  it('falls back to the profile prefix', () => {
    expect(agentFamily('agent', 'claude_kimi')).toBe('claude')
    expect(agentFamily('', 'grok')).toBe('grok')
    expect(agentFamily('', 'agy')).toBe('agy')
  })
})

describe('agentProfileBadge', () => {
  it('badges only non-default variants', () => {
    expect(agentProfileBadge('claude', 'claude')).toBe('')
    expect(agentProfileBadge('claude_kimi', 'claude')).toBe('kimi')
    expect(agentProfileBadge('claude_sub2api', 'claude')).toBe('gateway')
    expect(agentProfileBadge('', 'claude')).toBe('')
  })
  it('badges a codex session on a gateway the host found (one codex profile)', () => {
    // codex's gateway lives in its config.toml, not in the profile name
    expect(agentProfileBadge('codex', 'codex')).toBe('')
    expect(
      agentProfileBadge('codex', 'codex', 'test-sub2api.pollodev.com'),
    ).toBe('gateway')
    expect(agentProfileBadge('codex', 'codex', 'api.moonshot.cn')).toBe('kimi')
  })
})

describe('AgentAvatar', () => {
  it('uses the official Agy mark and a generic icon for unknown agents', () => {
    const agy = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'agy' }),
    )
    const unknown = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'unknown' }),
    )
    expect(agy).toMatch(
      /src="([^"]*agy[^"]*\.png|data:image\/png;base64,[^"]+)"/,
    )
    expect(agy).toContain('decoding="sync"')
    expect(agy).not.toContain('agent-avatar-fallback')
    expect(unknown).toContain('data-testid="agent-avatar-fallback"')
    expect(unknown).not.toContain('agent.png')
  })

  it('uses colored status dots and keeps idle unmarked', () => {
    const html = renderToStaticMarkup(
      createElement(AgentAvatar, {
        profile: 'claude_kimi',
        tone: 'running',
      }),
    )
    expect(html).toContain('data-testid="chat-status-dot"')
    expect(html).toContain('data-tone="running"')
    expect(html).toContain('-top-0.5 -left-0.5')
    expect(html).toContain('bg-brand-running')
    expect(html).toContain('width:12px;height:12px')
    expect(html).not.toContain('lucide-play')
    expect(html).toContain('data-testid="agent-avatar-badge"')
    expect(html).toContain('-right-0.5 -bottom-0.5')
    const done = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude', tone: 'done' }),
    )
    expect(done).toContain('data-tone="done"')
    expect(done).toContain('bg-brand-done')
    expect(done).not.toContain('lucide-check')
    const waiting = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude', tone: 'waiting' }),
    )
    expect(waiting).toContain('bg-brand-waiting')
    expect(waiting).not.toContain('lucide-pause')
    const failed = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude', tone: 'error' }),
    )
    expect(failed).toContain('bg-brand-error')
    expect(failed).not.toContain('lucide-x')
    const idle = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude_kimi', tone: 'idle' }),
    )
    expect(idle).not.toContain('chat-status-dot')
    expect(idle).toContain('agent-avatar-badge')
  })

  it('places unavailable above the backend badge without changing session tone', () => {
    const html = renderToStaticMarkup(
      createElement(AgentAvatar, {
        profile: 'claude_sub2api',
        tone: 'done',
        unavailable: 'Current service issue',
      }),
    )
    expect(html).toContain('data-unavailable="true"')
    expect(html).toContain('unavailable: Current service issue')
    expect(html).toContain('data-testid="agent-unavailable-badge"')
    expect(html).toContain('-top-0.5 -right-0.5')
    const badges = ['status', 'unavailable', 'backend'].map(
      (kind) =>
        html.match(
          new RegExp(`<span[^>]*data-corner-badge="${kind}"[^>]*>`),
        )?.[0] ?? '',
    )
    for (const [index, badge] of badges.entries()) {
      expect(badge).toContain(
        'inline-grid box-border place-items-center rounded-full border border-(--dot-ring,var(--brand-surface))',
      )
      expect(badge).toContain(
        index === 0 ? 'width:12px;height:12px' : 'width:14px;height:14px',
      )
      expect(badge).not.toMatch(/\b(?:ring|shadow)-/)
    }
    expect(html).toContain('lucide-x')
    expect(html).toContain('data-badge="gateway"')
    expect(html).toContain('data-tone="done"')
  })

  it('scales corner badges down cleanly for compact form selectors', () => {
    const compact = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude_kimi', size: 24 }),
    )
    const list = renderToStaticMarkup(
      createElement(AgentAvatar, { profile: 'claude_kimi', size: 40 }),
    )
    expect(compact).toContain('width:12px;height:12px')
    expect(list).toContain('width:14px;height:14px')
    const compactStatus = renderToStaticMarkup(
      createElement(AgentAvatar, {
        profile: 'claude_sub2api',
        size: 24,
        tone: 'waiting',
        unavailable: '',
      }),
    )
    expect(compactStatus.match(/width:10px;height:10px/g)).toHaveLength(1)
    expect(compactStatus.match(/width:12px;height:12px/g)).toHaveLength(2)
    expect(compactStatus).not.toContain('width:9px;height:9px')
  })
})

describe('AgentAvatar on a gateway', () => {
  it('shows the gateway badge and names the host in its label', () => {
    const html = renderToStaticMarkup(
      createElement(AgentAvatar, {
        agent: 'codex',
        profile: 'codex',
        backend: 'test-sub2api.pollodev.com',
      }),
    )
    expect(html).toContain('data-badge="gateway"')
    expect(html).toContain('Codex · test-sub2api.pollodev.com')
    const plain = renderToStaticMarkup(
      createElement(AgentAvatar, { agent: 'codex', profile: 'codex' }),
    )
    expect(plain).not.toContain('data-badge')
  })
})
