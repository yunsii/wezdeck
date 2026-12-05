// The 会话 list's row and section geometry, shared by the rows and their
// loading skeleton (docs/web-ux.md §8): the skeleton copied these classes by
// hand once and drifted; one source keeps the swap in place.

/** a chat row's box: 72 px, the 48 px avatar, 12 px gutters */
export const CHAT_ROW_BOX = 'flex h-18 items-center gap-3 px-3 py-0.5'

/** a chat row's avatar size */
export const CHAT_ROW_AVATAR = 48

/** a repository section's header bar: 32 px over a hairline */
export const REPO_SECTION_BAR =
  'flex h-8 items-center border-b border-brand-edge bg-brand-deck px-3'
