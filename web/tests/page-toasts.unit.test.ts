// covers: web/src/lib/page-toasts.ts
// Toasts belong to their page (docs/web-ux.md §11): leaving it dismisses
// them, but an app-wide toast stays, and one announcing the navigation it
// comes with rides that one navigation only.
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CARRY_TOAST, GLOBAL_TOAST, clearPageToasts } from '#/lib/page-toasts'

// sonner schedules its updates on frames
vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0))

describe('page toasts', () => {
  afterEach(() => {
    toast.dismiss()
    vi.restoreAllMocks()
  })

  it('clears page toasts, keeps global ones, carries one navigation', () => {
    toast('已复制引用', { id: 'page' })
    toast('有新版本', { id: 'global', className: GLOBAL_TOAST })
    toast('已归档会话', { id: 'carry', className: CARRY_TOAST })
    const dismiss = vi.spyOn(toast, 'dismiss')

    clearPageToasts('/zh/console/sessions')
    expect(dismiss.mock.calls.map(([id]) => id)).toEqual(['page'])

    // on the next page the carried toast is that page's own
    dismiss.mockClear()
    clearPageToasts('/zh/console/me')
    expect(dismiss.mock.calls.map(([id]) => id)).toContain('carry')
    expect(dismiss.mock.calls.map(([id]) => id)).not.toContain('global')
  })
})
