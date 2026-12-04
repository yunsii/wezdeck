import type { Page } from '@playwright/test'

export type SessionLifecycleFrame = {
  route: string
  header: string
  selected: string
  job: boolean
  form: boolean
  /** screen top of the first user message, null when none is drawn */
  prompt?: number | null
  /** its first characters: the same message, not another conversation's */
  promptText?: string
}

export function sessionLifecycleFindings(
  frames: Array<SessionLifecycleFrame>,
  requireSelection = false,
) {
  const findings: Array<{ kind: string; frame: number; route: string }> = []
  frames.forEach((frame, index) => {
    // the first message stays put from the creation view into the session
    // (both draw it at the thread's top): it moved or blinked out on the
    // swap. Switching to another conversation is not the handoff: only the
    // same message, drawn again on this route, counts.
    const before = frames[index - 1] as SessionLifecycleFrame | undefined
    if (before?.prompt != null && (before.job || frame.job)) {
      const same = (other: SessionLifecycleFrame) =>
        other.promptText === before.promptText && other.prompt != null
      if (frame.prompt == null) {
        if (
          frames
            .slice(index + 1)
            .some((later) => later.route === frame.route && same(later))
        )
          findings.push({
            kind: 'prompt-gone',
            frame: index,
            route: frame.route,
          })
      } else if (same(frame) && Math.abs(frame.prompt - before.prompt) > 4)
        findings.push({
          kind: 'prompt-moved',
          frame: index,
          route: frame.route,
        })
    }
    const id = frame.route.match(/\/console\/sessions\/([^/]+)$/)?.[1]
    if (!id || id === 'new' || id.startsWith('job-')) return
    if (!frame.header && !frame.job) {
      findings.push({ kind: 'blank-detail', frame: index, route: frame.route })
    } else if (frame.header && frame.header !== id) {
      findings.push({ kind: 'wrong-detail', frame: index, route: frame.route })
    }
    if (requireSelection && frame.header === id && !frame.selected) {
      findings.push({
        kind: 'missing-selection',
        frame: index,
        route: frame.route,
      })
    } else if (frame.selected && frame.selected !== id) {
      findings.push({
        kind: 'wrong-selection',
        frame: index,
        route: frame.route,
      })
    }
  })
  return findings
}

export async function startSessionLifecycleFrames(page: Page) {
  await page.evaluate(() => {
    const target = window as typeof window & {
      __sessionLifecycleFrames?: {
        frames: Array<SessionLifecycleFrame>
        stop: boolean
      }
    }
    const state = { frames: [] as Array<SessionLifecycleFrame>, stop: false }
    target.__sessionLifecycleFrames = state
    const readFrame = (): SessionLifecycleFrame => ({
      route: location.pathname,
      header:
        document.querySelector<HTMLElement>('[data-testid=session-title]')
          ?.dataset.sessionId ?? '',
      selected:
        document.querySelector<HTMLElement>('[data-session][aria-current=page]')
          ?.dataset.session ?? '',
      job: Boolean(
        document.querySelector('[data-testid=new-session-job-view]'),
      ),
      form: Boolean(document.querySelector('[data-testid=new-session-view]')),
      promptText: (
        document.querySelector(
          '[data-testid=session-detail] [data-role=user]',
        ) ?? document.querySelector('[data-testid=new-session-first-prompt]')
      )?.textContent
        .trim()
        .slice(0, 24),
      prompt: (() => {
        const bubble =
          document.querySelector(
            '[data-testid=session-detail] [data-role=user]',
          ) ?? document.querySelector('[data-testid=new-session-first-prompt]')
        return bubble ? Math.round(bubble.getBoundingClientRect().top) : null
      })(),
    })
    const sample = () => {
      // Check after the rAF's paint opportunity; route updates before React's
      // commit should not count as a visible blank frame.
      setTimeout(() => {
        if (!state.stop) state.frames.push(readFrame())
      }, 0)
      if (!state.stop) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
}

export async function finishSessionLifecycleFrames(
  page: Page,
  requireSelection = false,
) {
  const frames = await page.evaluate(() => {
    const state = (
      window as typeof window & {
        __sessionLifecycleFrames?: {
          frames: Array<SessionLifecycleFrame>
          stop: boolean
        }
      }
    ).__sessionLifecycleFrames
    if (!state) return []
    state.stop = true
    return state.frames
  })
  return sessionLifecycleFindings(frames, requireSelection)
}
