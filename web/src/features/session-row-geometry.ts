// The 会话 list's row geometry (its section bar is deck/bar's sectionBar), shared by the rows and their
// loading skeleton (docs/web-ux.md §8): the skeleton copied these classes by
// hand once and drifted; one source keeps the swap in place.

/** a chat row's box: 72 px, the 48 px avatar, 12 px gutters */
export const CHAT_ROW_BOX = 'flex h-18 items-center gap-3 px-3 py-0.5'

/** a chat row's avatar size */
export const CHAT_ROW_AVATAR = 48

/** a group member's row: as tall, indented past the group's line */
export const MEMBER_ROW_BOX = 'flex h-18 items-center gap-3 py-0.5 pr-3 pl-7'

/** a group member's avatar size */
export const MEMBER_ROW_AVATAR = 40
