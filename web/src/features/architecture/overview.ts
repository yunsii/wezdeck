// The system at a glance. Concepts on the cards and in `body`; file names,
// endpoints and fields go to `impl` (folded on the page). Keep it true to the
// code — docs/remote-access.md, docs/remote-sessions.md and docs/collab.md
// are the sources.
import type { Diagram, Lane } from './model'
import { CLOUD, DEVICE, WINDOWS } from './lanes'

// WSL is split in two columns so links between the wezdeck-host processes
// and what they read run between columns instead of through cards
const HOST: Lane = {
  key: 'wsl',
  label: { zh: 'WSL · wezdeck-host', en: 'WSL · wezdeck-host' },
}
const WORK: Lane = {
  key: 'work',
  label: { zh: 'WSL · 会话与工单', en: 'WSL · sessions and tickets' },
}

export const overview: Diagram = {
  id: 'overview',
  title: { zh: '全景', en: 'At a glance' },
  summary: {
    zh: 'Agent 跑在 WSL 的 tmux 里，需要完整 TUI 时再用所选终端（WezTerm 或 Windows Terminal）接入。网页端在别的设备上打开时经 Cloudflare 找到主机，再尽量直连；在主机上打开时直接问本机入口 wezdeck-host local。',
    en: 'Agents run in tmux inside WSL; the selected terminal (WezTerm or Windows Terminal) attaches when the full TUI is needed. The web console on another device finds the host through Cloudflare, then connects directly when it can; on the host it asks the local entry, wezdeck-host local.',
  },
  lanes: [DEVICE, CLOUD, HOST, WORK, WINDOWS],
  cards: [
    {
      id: 'remoteweb',
      lane: 'device',
      row: 1,
      title: { zh: '远程网页端', en: 'Remote web console' },
      sub: {
        zh: '手机、平板或其他电脑上的同一个控制台，经 relay',
        en: 'The same console on a phone, tablet or another computer, through the relay',
      },
      body: {
        zh: '配对后可在任何网络下查看与驱动主机上的 Agent 会话、处理工单。界面先显示本地缓存，再增量补新内容；写入需要主机批准过这台设备。',
        en: 'Once paired it follows and drives the agent sessions on the host and handles tickets from any network. It shows the local cache first and then fetches only what is new; writing needs the host to approve the device.',
      },
      impl: {
        zh: 'web/（TanStack Start + React）。连接：lib/remote-link.ts；缓存：IndexedDB（query-provider.tsx），会话按 lib/session-cache.ts 合并。',
        en: 'web/ (TanStack Start + React). Link: lib/remote-link.ts; cache: IndexedDB (query-provider.tsx), sessions merged by lib/session-cache.ts.',
      },
    },
    {
      id: 'localweb',
      lane: 'device',
      row: 3,
      title: { zh: '本机网页端', en: 'Local web console' },
      sub: {
        zh: '同一个控制台，走本机入口',
        en: 'The same console, through the local entry',
      },
      body: {
        zh: '在主机上打开控制台时，读写都直接走 127.0.0.1 上的本机入口，不需要配对；还多出「本机」「诊断」两页。',
        en: 'On the host itself the console reads and writes through the local entry on 127.0.0.1, with nothing to pair, and gains the This computer and Diagnostics pages.',
      },
      impl: {
        zh: 'lib/local-routes.ts、lib/runtime-client.ts：hostRead / hostWrite 先探测本机入口的能力（remote.read / remote.write），它不答时回落远程链接。',
        en: 'lib/local-routes.ts, lib/runtime-client.ts: hostRead / hostWrite probe the local entry for remote.read / remote.write and fall back to the remote link when it does not answer.',
      },
    },
    {
      id: 'worker',
      lane: 'cloud',
      row: 0,
      title: { zh: '站点', en: 'Site' },
      sub: {
        zh: 'Worker 提供页面，鉴权后转发 /relay',
        en: 'A Worker serves the app and forwards /relay',
      },
      body: {
        zh: '站点 Worker 发布 Web 应用（带每次请求一个 nonce 的强制 CSP），/relay 请求先核对令牌，再转给另一个 Worker 里的 HostRelay。它不保存会话内容。',
        en: 'The site Worker serves the web app (with an enforced, per-request nonce CSP); /relay requests have their token checked and are handed to HostRelay in a separate Worker. It keeps no session content.',
      },
      impl: {
        zh: 'web/src/server.ts、web/src/security-headers.ts、web/src/relay/relay-fetch.ts、web/wrangler.jsonc。',
        en: 'web/src/server.ts, web/src/security-headers.ts, web/src/relay/relay-fetch.ts, web/wrangler.jsonc.',
      },
    },
    {
      id: 'do',
      lane: 'cloud',
      row: 2,
      title: { zh: 'HostRelay', en: 'HostRelay' },
      sub: {
        zh: '配对校验、信令、兜底中转',
        en: 'Pairing check, signaling, fallback relay',
      },
      body: {
        zh: '一个 Durable Object 守着主机的长连接。远程网页端带配对令牌接入，它负责交换建立直连所需的信令；直连打不通时，请求经它的 WebSocket 中转。',
        en: 'A Durable Object holds the host’s long-lived socket. Remote web consoles join with a pairing token; it exchanges the signaling for a direct connection and relays requests over WebSocket when that fails.',
      },
      impl: {
        zh: '独立 Worker wezdeck-relay-do（web/wrangler.relay.jsonc、src/relay/do-worker.ts）里的 web/src/relay/host-relay.ts；令牌由 scripts/dev/install-remote-relay.sh 生成与轮换。',
        en: 'web/src/relay/host-relay.ts in its own Worker, wezdeck-relay-do (web/wrangler.relay.jsonc, src/relay/do-worker.ts); tokens from scripts/dev/install-remote-relay.sh.',
      },
    },
    {
      id: 'wezterm',
      lane: 'windows',
      row: 1,
      title: { zh: '终端', en: 'Terminal' },
      sub: {
        zh: 'WezTerm 或 Windows Terminal，按需打开',
        en: 'WezTerm or Windows Terminal, on demand',
      },
      body: {
        zh: '只是一个接入 tmux 的窗口：主题、字体和默认的 tmux 程序，不装业务快捷键。会话、工作区、Agent 状态与动作都归网页端；网页端可按会话打开或聚焦它。',
        en: 'Just a window onto tmux: theme, font and the default tmux program, with no business shortcuts. Sessions, workspaces, agent status and actions belong to the web console, which can open or focus it per session.',
      },
      impl: {
        zh: 'wezterm-x/runtime-entry.lua → lua/minimal_ui.lua（config.keys = {}）；终端选择 terminal.status / terminal.select。',
        en: 'wezterm-x/runtime-entry.lua → lua/minimal_ui.lua (config.keys = {}); terminal choice via terminal.status / terminal.select.',
      },
    },
    {
      id: 'runtime',
      lane: 'windows',
      row: 3,
      title: { zh: 'WezDeck Runtime', en: 'WezDeck Runtime' },
      sub: {
        zh: '本地服务，只听 127.0.0.1',
        en: 'The local service, loopback only',
      },
      body: {
        zh: 'Windows 上的常驻服务：替 WSL 里的脚本做剪贴板、窗口焦点、VS Code、浏览器等主机操作，采样输入法与日志；作为本机入口的 Windows 桌面适配器，回答输入法、调试浏览器的读取和聚焦、VS Code 动作。',
        en: 'A resident Windows service: host actions for scripts in WSL (clipboard, window focus, VS Code, browser) and samples of the input method and logs; as the local entry’s Windows desktop adapter it answers the input-method and debug-browser reads and the focus / VS Code actions.',
      },
      impl: {
        zh: 'native/wezdeck-runtime/windows（C#，ASP.NET）。HTTP 127.0.0.1:35791 只服务本机入口（带 Origin 的读取一律拒绝）；脚本经 wezdeck-runtime-cli.exe 走命名管道。',
        en: 'native/wezdeck-runtime/windows (C#, ASP.NET). HTTP 127.0.0.1:35791 serves the local entry only (any read with an Origin is refused); scripts use the named pipe through wezdeck-runtime-cli.exe.',
      },
    },
    {
      id: 'slot',
      lane: 'windows',
      row: 4,
      title: { zh: '浏览器槽', en: 'Browser slot' },
      sub: {
        zh: 'Ego 或调试 Chrome，二选一',
        en: 'Ego or the debug Chrome, one at a time',
      },
      body: {
        zh: '给 Agent 用的浏览器。同一时间只开一个后端：切换时准备新的一边、停掉另一边。',
        en: 'The browser agents use. One backend at a time: switching prepares the chosen side and stops the other.',
      },
      impl: {
        zh: 'scripts/runtime/apply-browser-backend.sh；状态 state/browser-agent/status.json，Runtime 经 /api/v1/browser 读出。',
        en: 'scripts/runtime/apply-browser-backend.sh; status in state/browser-agent/status.json, read back via /api/v1/browser.',
      },
    },
    {
      id: 'tmux',
      lane: 'work',
      row: 1,
      title: { zh: 'tmux 与 Agent', en: 'tmux and agents' },
      sub: {
        zh: 'Claude / Codex / Grok / Agy，各在自己的窗格',
        en: 'Claude / Codex / Grok / Agy, each in its pane',
      },
      body: {
        zh: '每个仓库或工作树一个 tmux 会话，Agent 跑在窗格里。网页端发的消息就是粘贴进这个窗格。',
        en: 'A tmux session per repository or worktree, agents in its panes. A message from the web console is pasted into that pane.',
      },
      impl: {
        zh: '启动统一经 scripts/runtime/agent-launcher.sh；工作树由 open-task-window 创建。',
        en: 'Every launch goes through scripts/runtime/agent-launcher.sh; worktrees come from open-task-window.',
      },
    },
    {
      id: 'relay',
      lane: 'wsl',
      row: 1,
      title: { zh: 'relay', en: 'relay' },
      sub: {
        zh: 'wezdeck-host：远程请求的主机端',
        en: 'wezdeck-host: the host end of remote requests',
      },
      body: {
        zh: '常驻的 systemd 服务：连着 HostRelay，接受直连，回答读取请求，验签后执行写入；状态有变化时经 HostRelay 发 Web Push。',
        en: 'A resident systemd service: holds the HostRelay socket, accepts direct connections, answers reads, runs writes after checking their signature, and sends Web Push through HostRelay when state changes.',
      },
      impl: {
        zh: 'native/wezdeck-host（Go）relay.go、remote_write.go、remote_transcript.go；推送 push_watcher.go；日志 relay.log。',
        en: 'native/wezdeck-host (Go) relay.go, remote_write.go, remote_transcript.go; push push_watcher.go; log relay.log.',
      },
    },
    {
      id: 'local',
      lane: 'wsl',
      row: 3,
      title: { zh: '本机入口', en: 'Local entry' },
      sub: {
        zh: 'wezdeck-host local：本机网页端唯一的入口',
        en: 'wezdeck-host local: the local console’s one entry',
      },
      body: {
        zh: '在 WSL 里随系统启动，直接回答会话、工单、诊断；只有 Windows 能办的（输入法、调试浏览器、聚焦终端、打开 VS Code）转给 Runtime，Runtime 停了就只有这几项不可用。',
        en: 'Starts with WSL and answers sessions, tickets and diagnostics itself; what only Windows can do (input method, debug browser, focusing a terminal, opening VS Code) it forwards to the Runtime, so a stopped Runtime takes out only those.',
      },
      impl: {
        zh: 'native/wezdeck-host/internal/localhttp（Go），HTTP 127.0.0.1:35793，wezdeck-local.service；桌面适配器 desktop.go。',
        en: 'native/wezdeck-host/internal/localhttp (Go), HTTP 127.0.0.1:35793, wezdeck-local.service; desktop adapter desktop.go.',
      },
    },
    {
      id: 'bridge',
      lane: 'wsl',
      row: 4,
      title: { zh: 'bridge', en: 'bridge' },
      sub: {
        zh: 'wezdeck-host：Runtime 进 WSL 的通道',
        en: 'wezdeck-host: the Runtime’s way into WSL',
      },
      body: {
        zh: 'Runtime 要在 Windows 上聚焦某个会话的终端时，经它问 WSL 那个会话在哪个窗格。它和本机入口共用同一个 dispatch，本机网页端的请求不经过它。',
        en: 'When the Runtime focuses a session’s terminal on Windows, it asks WSL through the bridge which pane the session is in. It shares one dispatch with the local entry; the host browser’s requests never pass through it.',
      },
      impl: {
        zh: 'wezdeck-host serve（unix socket），Runtime 经 wsl.exe 上的 attach 进程连接；serve.go 按白名单分发。',
        en: 'wezdeck-host serve (unix socket), reached by the Runtime through an attach process under wsl.exe; serve.go dispatches an allowlist.',
      },
    },
    {
      id: 'attention',
      lane: 'work',
      row: 2,
      title: { zh: '会话状态', en: 'Session state' },
      sub: {
        zh: 'attention.json：谁在跑、谁在等你',
        en: 'attention.json: who runs, who waits on you',
      },
      body: {
        zh: 'Agent 的 hook 把每个会话的窗格、状态（运行中、等你、本轮结束）写到这里，网页端的会话列表和推送提醒都从它读。',
        en: 'Agent hooks record each session’s pane and status (running, waiting on you, finished its turn); the web console’s session list and push notifications both read it.',
      },
      impl: {
        zh: '见 docs/agent-attention.md。',
        en: 'See docs/agent-attention.md.',
      },
    },
    {
      id: 'cli',
      lane: 'work',
      row: 0,
      title: { zh: 'WezDeck CLI', en: 'WezDeck CLI' },
      sub: {
        zh: 'wezdeck 命令，wezdeck-host 执行',
        en: 'wezdeck command, handled by wezdeck-host',
      },
      body: {
        zh: '在 POSIX 终端运行；Windows PowerShell 可先启动 WSL。会话接力命令会进入存活窗格，或用原记录摘要启动新会话。',
        en: 'Runs in a POSIX terminal; Windows PowerShell can start WSL first. Session relay enters a live pane or starts a new conversation with a brief from the original transcript.',
      },
      impl: {
        zh: 'scripts/runtime/cli/wezdeck → native/wezdeck-host/session_cli.go → tmux；Agent 启动经 agent-launcher.sh。',
        en: 'scripts/runtime/cli/wezdeck → native/wezdeck-host/session_cli.go → tmux; agents start through agent-launcher.sh.',
      },
    },
    {
      id: 'tickets',
      lane: 'work',
      row: 5,
      title: { zh: '工单库', en: 'Ticket store' },
      sub: {
        zh: '跨仓库委托，后台 Agent 执行',
        en: 'Cross-repo hand-offs, run by headless agents',
      },
      body: {
        zh: '把活儿从一个仓库交给另一个：每张工单是一份文件和一串事件，后台 Agent 调研、实现，需要你拍板时停下来问。',
        en: 'Work handed from one repository to another: a ticket is a file plus an event log; a headless agent researches and implements, and stops to ask when it needs you.',
      },
      impl: {
        zh: '~/.agent/tickets；CLI 与 api：skills/agent-collab/（ticket、lib/api.py）。',
        en: '~/.agent/tickets; CLI and api: skills/agent-collab/ (ticket, lib/api.py).',
      },
    },
  ],
  links: [
    {
      from: 'remoteweb',
      to: 'worker',
      kind: 'data',
      label: { zh: '页面', en: 'app' },
    },
    {
      from: 'remoteweb',
      to: 'do',
      label: { zh: '配对 · 信令', en: 'pairing · signaling' },
    },
    { from: 'do', to: 'relay', label: { zh: '主机长连接', en: 'host socket' } },
    {
      from: 'remoteweb',
      to: 'relay',
      kind: 'fallback',
      label: { zh: 'WebRTC 直连', en: 'WebRTC direct' },
    },
    {
      from: 'localweb',
      to: 'local',
      label: { zh: '127.0.0.1', en: '127.0.0.1' },
    },
    {
      from: 'local',
      to: 'runtime',
      label: { zh: '桌面适配器', en: 'desktop adapter' },
    },
    { from: 'runtime', to: 'bridge', label: { zh: 'wsl.exe', en: 'wsl.exe' } },
    {
      from: 'runtime',
      to: 'wezterm',
      kind: 'trigger',
      label: { zh: '打开 · 聚焦', en: 'open · focus' },
    },
    { from: 'wezterm', to: 'tmux', label: { zh: '接入', en: 'attaches' } },
    { from: 'runtime', to: 'slot', kind: 'trigger' },
    { from: 'relay', to: 'tmux', label: { zh: '粘贴写入', en: 'paste' } },
    {
      from: 'cli',
      to: 'tmux',
      label: { zh: '接入 · 接力', en: 'attach · relay' },
    },
    {
      from: 'tmux',
      to: 'attention',
      kind: 'trigger',
      label: { zh: 'hook', en: 'hooks' },
    },
    { from: 'relay', to: 'attention', kind: 'data' },
    { from: 'local', to: 'attention', kind: 'data' },
    { from: 'local', to: 'tickets', kind: 'data' },
    { from: 'bridge', to: 'attention', kind: 'data' },
  ],
}
