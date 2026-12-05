import type { Page } from '@playwright/test'

export type SessionLifecycleFrame = {
  route: string
  header: string
  selected: string
  job: boolean
  /** stable id stamped on the mounted job-view root to catch remounts */
  jobMountId?: number
  form: boolean
  /** screen top of the first user message, null when none is drawn */
  prompt?: number | null
  /** its first characters: the same message, not another conversation's */
  promptText?: string
}

export type LifecycleViewTransition = {
  from: string
  to: string
}

function isCreationRoute(pathname: string) {
  return /\/console\/sessions\/(?:new|job-[^/]+)$/.test(pathname)
}

export function sessionLifecycleFindings(
  frames: Array<SessionLifecycleFrame>,
  requireSelection = false,
  transitions: Array<LifecycleViewTransition> = [],
) {
  const findings: Array<{ kind: string; frame: number; route: string }> = []
  transitions.forEach((tr, index) => {
    if (isCreationRoute(tr.from) || isCreationRoute(tr.to)) {
      findings.push({
        kind: 'job-view-transition',
        frame: index,
        route: `${tr.from} -> ${tr.to}`,
      })
    }
  })
  frames.forEach((frame, index) => {
    // the first message stays put from the creation view into the session
    // (both draw it at the thread's top): it moved or blinked out on the
    // swap. Switching to another conversation is not the handoff: only the
    // same message, drawn again on this route, counts.
    const before = frames[index - 1] as SessionLifecycleFrame | undefined
    if (
      before?.job &&
      frame.job &&
      before.jobMountId != null &&
      frame.jobMountId != null &&
      before.jobMountId !== frame.jobMountId
    ) {
      findings.push({
        kind: 'job-remount',
        frame: index,
        route: frame.route,
      })
    }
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
        transitions: Array<LifecycleViewTransition>
        stop: boolean
        restoreVT?: () => void
      }
    }
    const state: NonNullable<typeof target.__sessionLifecycleFrames> = {
      frames: [],
      transitions: [],
      stop: false,
    }
    let nextMountId = 1
    const mountIds = new WeakMap<Element, number>()
    const origStartVT =
      typeof document.startViewTransition === 'function'
        ? document.startViewTransition.bind(document)
        : null
    if (origStartVT) {
      document.startViewTransition = ((
        ...args: Parameters<typeof origStartVT>
      ) => {
        const from = location.pathname
        const transition = origStartVT(...args)
        void transition.updateCallbackDone.then(() => {
          if (!state.stop) {
            state.transitions.push({ from, to: location.pathname })
          }
        })
        return transition
      }) as typeof document.startViewTransition
      state.restoreVT = () => {
        document.startViewTransition = origStartVT
      }
    }
    target.__sessionLifecycleFrames = state
    const readFrame = (): SessionLifecycleFrame => {
      const jobEl = document.querySelector('[data-testid=new-session-job-view]')
      let jobMountId: number | undefined
      if (jobEl) {
        jobMountId = mountIds.get(jobEl)
        if (jobMountId == null) {
          jobMountId = nextMountId++
          mountIds.set(jobEl, jobMountId)
        }
      }
      return {
        route: location.pathname,
        header:
          document.querySelector<HTMLElement>('[data-testid=session-title]')
            ?.dataset.sessionId ?? '',
        selected:
          document.querySelector<HTMLElement>(
            '[data-session][aria-current=page]',
          )?.dataset.session ?? '',
        job: Boolean(jobEl),
        jobMountId,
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
            ) ??
            document.querySelector('[data-testid=new-session-first-prompt]')
          return bubble ? Math.round(bubble.getBoundingClientRect().top) : null
        })(),
      }
    }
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
  const { frames, transitions } = await page.evaluate(() => {
    const state = (
      window as typeof window & {
        __sessionLifecycleFrames?: {
          frames: Array<SessionLifecycleFrame>
          transitions: Array<LifecycleViewTransition>
          stop: boolean
          restoreVT?: () => void
        }
      }
    ).__sessionLifecycleFrames
    if (!state) return { frames: [], transitions: [] }
    state.stop = true
    state.restoreVT?.()
    return { frames: state.frames, transitions: state.transitions }
  })
  return sessionLifecycleFindings(frames, requireSelection, transitions)
}
