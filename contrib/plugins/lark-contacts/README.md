# Lark contact suggestions

Optional Web `@` suggestions backed by the host user's `lark-cli` profile.

The plugin is disabled by default. Enable it only on a machine with private
`WEZDECK_LARK_CONTACTS_PROFILE` and `WEZDECK_LARK_CONTACTS_EXPECTED_OPEN_ID`
values matching the intended local `lark-cli` user login. Remote devices also
need their approved device IDs in `WEZDECK_LARK_CONTACTS_DEVICE_IDS` (a
comma-separated allowlist), or `*` for every approved device. The private
config lives in a 0600 file under `~/.config/shell-env.d/`; the plugin loads
it through the managed env loader. `bin/configure.sh` pins the current active
`lark-cli` user profile, verifies it, and configures all approved devices.
It refuses to overwrite an existing private config.

The `status` command verifies the bound user every 15 minutes, including
before returning a cached result. The Host keeps positive query results for
24 hours and empty results for 5 minutes, and the people those results named
(name, default name, department, email; at most 2000). Both live in memory
and in `~/.local/state/wezdeck/contact-cache.json` (0600, override with
`WEZDECK_CONTACT_CACHE`), bound to the verified identity — another identity
starts it over — so a release's restart keeps them: a search costs two
`lark-cli` calls, 1.2–3.5 s. A `{"local": true}` query matches only those
people (name, default name or email, prefix first) without calling
`lark-cli`; the Web composer shows it at once and replaces it with the
search 250 ms later. Delete the file to forget them. The
`suggest` command reads the query from stdin, searches with `lark-cli` as that
user, then reads the returned IDs in one batch. It chooses `en_name`, then a
Latin nickname, then the default `name`. This detail read needs `contact:contact.base:readonly`; a
missing scope fails the contact group instead of treating a localized Chinese
name as English. It returns the chosen name, default name, department and
email for candidate display; selecting a candidate
inserts only `@name` into the agent message; it never notifies the person.

The CLI currently requires `--query` and batch `user_ids` arguments, so search
terms and lookup IDs are briefly visible to local process inspection.
Neither command prints them to its structured result or logs them. Run
`tests/run.sh` with a fake CLI to check the redaction contract.
