/** The selected surface of a session row. Swaps at once with the selection:
 * a shared `layoutId` glide crossed the rows between and showed as a flicker
 * on them in the wide split (split-list-stability.cdp.test.ts); it had never
 * run until domMax came in (2026-12-03), so the swap stays instant. */
export function SessionSelection({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <span
      aria-hidden
      className="session-selection pointer-events-none absolute inset-0"
    />
  )
}
