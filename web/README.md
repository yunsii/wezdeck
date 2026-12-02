# WezDeck Runtime Console

TanStack Start dashboard for the local WezDeck Runtime.

## Development

```bash
corepack pnpm install
corepack pnpm run dev
```

The dashboard probes its one loopback entry, `wezdeck-host local`
(`http://127.0.0.1:35793`), by default. Run the local contract mock in a
second terminal when that entry is not available:

```bash
corepack pnpm run mock-runtime
```

Override the endpoint with `VITE_WEZDECK_LOCAL_URL` (the mock listens on
35791). On the host the browser connects directly to the loopback entry; the
Worker never reaches the machine itself. Away from the host, the collab view
goes through the HostRelay Durable Object and a WebRTC DataChannel to
`wezdeck-host relay` — see [`docs/remote-access.md`](../docs/remote-access.md). Chrome Private Network Access requires
the entry to answer preflight with
`Access-Control-Allow-Private-Network: true` (see
`native/wezdeck-host/internal/localhttp/server.go`); without that grant the
overview shows the entry as offline even when
`http://127.0.0.1:35793/api/v1/health` works from curl. The **WSL bridge**
status needs `native/wezdeck-host/bin/wezdeck-host` (built by sync via
`native/wezdeck-host/build.sh`).
