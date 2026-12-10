import type { Page } from '@playwright/test'

/**
 * Open the 会话 list's 已处理 section (session-list-sections.tsx folds it by
 * default): fixtures full of idle sessions with no inbox entry land there,
 * and a case that drives those rows needs them on screen. Before goto.
 */
export const showHandled = (page: Page) =>
  page.addInitScript(() => {
    try {
      localStorage.setItem('wezdeck.session-handled-open', '1')
    } catch {
      // an opaque origin: the fold stays as it is
    }
  })
