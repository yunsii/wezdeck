// Each cdp test file starts with an empty WezDeck session store
// (docs/session-identity.md). The files share one stack and reuse fixture
// agent ids (restart-s1, fresh-session, …) on fresh tmux servers; a store
// kept across files chains one fixture's chats into another file's session,
// so results depended on file order. The relay rebuilds the store from the
// attention fixture on its next list. Real agent ids are unique, so the
// host never needs this.
import { rmSync } from 'node:fs'

const store = process.env.WEZDECK_TEST_SESSIONS
if (store) rmSync(store, { force: true })
