import type { Text } from './model'
import { bridgeCapabilities } from './bridge-capabilities'
import { relayOtherCapabilities } from './relay-other-capabilities'
import { deferredWriteCapabilities } from './deferred-capabilities'

export type Capability = { name: string; what: Text }
export type CapabilityGroup = {
  id:
    | 'local-http'
    | 'runtime-actions'
    | 'relay-reads'
    | 'relay-writes'
    | 'relay-other'
    | 'bridge'
  title: Text
  summary: Text
  /** where the list lives in the source */
  source: string
  items: Array<Capability>
}

const c = (name: string, zh: string, en: string): Capability => ({
  name,
  what: { zh, en },
})

export const capabilityGroups: Array<CapabilityGroup> = [
  {
    id: 'local-http',
    title: { zh: '本机入口：HTTP 接口', en: 'Local entry: HTTP endpoints' },
    summary: {
      zh: '网页唯一的本机入口 wezdeck-host local（127.0.0.1:35793）。只有 Windows 能办的读取与动作，由它转给桌面适配器（Windows 上是 Runtime）；网页从不直接访问 Runtime。',
      en: 'The page’s one loopback entry, wezdeck-host local (127.0.0.1:35793). What only Windows can do it forwards to its desktop adapter (on Windows, the Runtime); the page never calls the Runtime itself.',
    },
    source: 'native/wezdeck-host/internal/localhttp/server.go',
    items: [
      c(
        '/api/v1/health',
        '是否就绪、运行时长、能力清单，以及桌面适配器是否可用（desktop.ready）',
        'Readiness, uptime, the capability list, and whether the desktop adapter answers (desktop.ready)',
      ),
      c(
        '/api/v1/rime/stats',
        'Rime 输入法的输入统计（经桌面适配器）',
        'Typing statistics from the Rime input method (desktop adapter)',
      ),
      c('/api/v1/ime', '输入法中英状态（经适配器）', 'IME state (adapter)'),
      c(
        '/api/v1/chrome',
        '调试 Chrome 是否在跑、端口与标签页（经桌面适配器）',
        'Whether the debug Chrome runs, its port and tabs (desktop adapter)',
      ),
      c(
        '/api/v1/browser',
        '浏览器槽：当前后端（ego / cdp）与是否在运行（经桌面适配器）',
        'The browser slot: backend (ego / cdp) and whether it runs (desktop adapter)',
      ),
      c('/api/v1/wsl', 'bridge 是否可用', 'Whether the bridge is available'),
      c(
        '/api/v1/diagnostics',
        '按类别读日志、延迟与计数',
        'Logs, latencies and counters by category',
      ),
      c(
        '/api/v1/clients',
        '本机访问过入口的来源（Origin + 浏览器，请求 / 写入次数，实时连接），存在内存里',
        'Sources on the host that used the entry (Origin + browser, requests / writes, live sockets), kept in memory',
      ),
      c(
        '/api/v1/web-events',
        '本机控制台的限量事件批次，写入独立轮转日志供诊断',
        'Bounded local console events, written to a separate rotating diagnostic log',
      ),
      c(
        '/api/v1/terminal-client',
        '读取或切换打开会话用的终端客户端',
        'Read or switch the terminal client sessions open in',
      ),
      c(
        '/api/v1/collab/<命令>',
        '工单：health / list / show / events / run / prompt / transcript / metrics / graph',
        'Tickets: health / list / show / events / run / prompt / transcript / metrics / graph',
      ),
      c(
        '/api/v1/remote/<读取>',
        '与 relay 相同的会话读取与写入（见下方 relay 读取 / 写入）',
        'The relay’s session reads and writes (see relay reads / writes below)',
      ),
      c(
        '/api/v1/actions/<域>/<动作>',
        'Windows 动作 sessions/focus、sessions/focus_window、vscode/focus_or_open：校验来源、JSON 与体积后转给桌面适配器',
        'The Windows actions sessions/focus, sessions/focus_window, vscode/focus_or_open: origin, JSON and size checked, then forwarded to the desktop adapter',
      ),
      c(
        '/events',
        'WebSocket：统计正在打开的页面，并在会话或诊断请求变化时推一个「该重新读了」的提醒帧（{t: session} / {t: diag}），不推内容',
        'WebSocket: counts the pages open now and sends a bare “read again” nudge ({t: session} / {t: diag}) when sessions or diagnostics requests change; never content',
      ),
    ],
  },
  {
    id: 'runtime-actions',
    title: { zh: 'Runtime：主机操作', en: 'Runtime: host actions' },
    summary: {
      zh: '全部动作走命名管道，调用方是 WSL 里的脚本（剪贴板 agent-clipboard.sh、打开链接 link-open.sh，经 wezdeck-runtime-cli.exe）。Runtime 的 HTTP 只服务本机入口：health、四项桌面读取与 POST /api/v1/actions 下的白名单动作（sessions/focus、sessions/focus_window、vscode/focus_or_open，禁用 code_command）；带 Origin 的读取一律拒绝，见 RuntimeWebServer.cs。',
      en: 'Every action is reachable over the named pipe, called by scripts in WSL (clipboard via agent-clipboard.sh, links via link-open.sh, through wezdeck-runtime-cli.exe). The Runtime’s HTTP serves only the local entry: health, the four desktop reads and the allowlisted POST /api/v1/actions (sessions/focus, sessions/focus_window, vscode/focus_or_open, rejecting code_command); any read carrying an Origin is refused — see RuntimeWebServer.cs.',
    },
    source: 'native/wezdeck-runtime/windows/src/Runtime/RequestRouter.cs',
    items: [
      c(
        'vscode/focus_or_open',
        '聚焦某目录的 VS Code，没有就打开',
        'Focus the VS Code window for a folder, or open one',
      ),
      c(
        'vscode/focus',
        '聚焦已打开的 VS Code 窗口',
        'Focus an open VS Code window',
      ),
      c('vscode/close', '关闭 VS Code 窗口', 'Close a VS Code window'),
      c(
        'sessions/focus',
        '按需打开或聚焦会话的终端窗格',
        'Open or focus a session’s terminal pane on demand',
      ),
      c('sessions/focus_window', '打开指定终端窗口', 'Open a terminal window'),
      c(
        'chrome/focus_or_start',
        '聚焦调试 Chrome，没有就启动',
        'Focus the debug Chrome, or start it',
      ),
      c(
        'clipboard/resolve_for_paste',
        '读取剪贴板内容与图片格式，供主机诊断验收',
        'Read clipboard text and image formats for host diagnostics',
      ),
      c(
        'clipboard/write_text',
        '写文本到 Windows 剪贴板',
        'Write text to the Windows clipboard',
      ),
      c(
        'clipboard/write_image_file',
        '把图片文件放进 Windows 剪贴板',
        'Put an image file on the Windows clipboard',
      ),
      c('ime/query_state', '查询输入法状态', 'Query the input method state'),
    ],
  },
  {
    id: 'relay-reads',
    title: { zh: 'relay：读取', en: 'relay: reads' },
    summary: {
      zh: '远程网页端经 relay、本机网页端经本机入口 wezdeck-host local（进程内调 dispatch）调用，两边跑的是同一个 readRPC。远程读取要求已批准设备；联系人查询还要求设备在专门允许列表中。',
      en: 'Remote browsers call through the relay and local ones through the local entry, wezdeck-host local (dispatch in-process); both use readRPC. Remote reads require an approved device, and contact lookup also requires a separate device allowlist.',
    },
    source: 'native/wezdeck-host/relay.go (readRPC)',
    items: [
      c(
        'sessions',
        '会话列表：状态、窗格、最近一句',
        'The session list: state, pane, last line',
      ),
      c('windows', '受管 tmux 窗口与窗格', 'Managed tmux windows and panes'),
      c(
        'session',
        '一条会话的对话：首屏 / since 增量 / before 更早',
        'One conversation: first page / since / before',
      ),
      c('session.image', '读取转录原图分块', 'Read transcript image chunks'),
      c(
        'session.file',
        '读取会话作用域内的方案文档、Artifact 或仓库源码（脱敏、限大小，支持行号定位）',
        'Read a plan doc, artifact, or checkout file within the session scope (redacted, bounded, with line targeting)',
      ),
      c(
        'contact.suggest',
        '按需读取已启用插件提供的成员候选（不返回飞书 ID）',
        'On-demand member suggestions from the enabled contact plugin (no Feishu IDs returned)',
      ),
      c(
        'collab.run.chat',
        '把工单无头运行（子单 / 独立工人 / 调研）解析为统一 ChatThread 对话流（优先原生转录，回退 stream.jsonl）',
        'Parse a headless ticket run into unified ChatThread messages (native transcript first, stream.jsonl fallback)',
      ),
      c(
        'collab.diff',
        '读取工单或父单集成工作树相对基线的净变更 Diff（限文件数与大小、脱敏），供全屏 Diff 抽屉审阅',
        'Read bounded, redacted net git diffs for ticket or integration worktrees against their base commit',
      ),
      c(
        'collab.manager.chat',
        '读取工单顶层管理会话的对话流（支持 live 实时与 parked 终态磁盘转录只读回放）',
        'Read a ticket Manager Session conversation stream (both live panes and parked disk transcripts)',
      ),
      c(
        'upload.get',
        '已上传图片与工单附件的原图分块',
        'A chunk of an uploaded image or ticket attachment original',
      ),
      c(
        'sent.list',
        '网页端已发送消息记录（含文本与附件、按会话 / 仓库 / 全部与未确认筛选）',
        'Host-persisted sent message history (text and attachments, scoped by session / repo / all and delivery status)',
      ),
      c('repos', '可以新开会话的仓库', 'Repositories a session can start in'),
      c(
        'repo.links',
        '仓库外链列表（复用 vscode-links，含仓库主页与项目自定义外链）',
        'Repository external links (via vscode-links: repo homepage and project-configured links)',
      ),
      c(
        'repo.icon',
        '仓库头像图标（按哈希取一次，浏览器缓存）',
        'Repository avatar icon (fetched once per hash, cached by the browser)',
      ),
      c(
        'agent.profiles',
        '主机注册的 agent profile 与默认项（不含凭据）',
        'Host agent profiles and default (without credentials)',
      ),
      c(
        'workstations',
        '某仓库按方向分组的工作站与是否空闲，供新会话选方向复用',
        'A repository’s workstations by direction and whether each is idle, for 新会话 to reuse one',
      ),
      c('ticket.targets', '开单目标仓库', 'Ticket target repositories'),
      c(
        'session.new.job',
        '新开会话任务的进度',
        'Progress of a session being started',
      ),
      c(
        'session.handoff.job',
        '跨 agent 接力任务的进度',
        'Progress of a cross-agent handoff',
      ),
      c(
        'session.history',
        '同一工作目录里可验证归属的历史会话，供「切换会话」选择',
        'Verified earlier conversations in this worktree, for Switch conversation',
      ),
      c(
        'session.search',
        '跨所有仍存在的工作树搜索会话标题、任务轨迹与提问摘要',
        'Find conversations across existing worktrees by title, task timeline and prompt excerpt',
      ),
      c(
        'session.search.detail',
        '预览目标历史会话的完整任务轨迹',
        'Preview the full task timeline of a historical conversation',
      ),
      c(
        'session.open.job',
        '全局历史会话恢复任务的启动、完成或失败状态',
        'Progress and outcome of a global conversation recovery',
      ),
      c(
        'session.git',
        '会话所在检出的改动文件、未推送 / 未拉取与最近提交（点 git 标签时）',
        'Changed files, unpushed / unpulled and recent commits of the checkout (on tapping the git tag)',
      ),
      c(
        'session.git.diff',
        '某个改动文件的 diff（git 抽屉里选中或点开时；只读当前状态里列出的文件，脱敏并截断）',
        "One changed file's diff (when picked in the git drawer; only a file the status lists, redacted and clipped)",
      ),
      c(
        'session.git.commit',
        '某个提交的完整说明与各文件 diff（git 抽屉「提交」页选中或点开时；合并提交对第一父，脱敏并截断）',
        "One commit's whole message and each file's diff (when picked in the git drawer's 提交 tab; a merge against its first parent, redacted and clipped)",
      ),
      c(
        'session.skills',
        '会话 agent 实际加载的 skill（Claude 读会话记录、Codex 读 rollout、Grok 跑 inspect），供「能力」与输入框 / 补全',
        'Skills the session agent was actually given (Claude transcript, Codex rollout, Grok inspect), for 能力 and the composer / completion',
      ),
      c(
        'session.autotitle.status',
        '读取后台会话自动标题配置、可用本地 CLI 智能体与各会话当前标题来源',
        'Read background session auto-title config, available host CLI providers and current session title sources',
      ),
      c('habit.weekly', '读取缓存周报', 'Read the cached habit report'),
      c(
        'input.metrics',
        '读取网页输入来源汇总',
        'Read Web input provenance totals',
      ),
      c('habit.schedule.status', '读取周报定时器', 'Read the habit timer'),
      c('schedule.list', '查看 WSL 定时任务', 'List WSL scheduled tasks'),
      c('host.warp.status', '读取 One Client 状态', 'Read One Client status'),
      c(
        'host.resources',
        '读取系统盘、WSL 磁盘与内存负载采样',
        'Read system and WSL disk, memory and load samples',
      ),
      c(
        'host.disk.candidates',
        '按需盘点可再生成缓存与构建产物',
        'Inventory regenerable caches and build output on demand',
      ),
      c(
        'host.oppo.status',
        '查看 OPPO 远控状态',
        'Read OPPO remote-control status',
      ),
    ],
  },
  {
    id: 'relay-writes',
    title: { zh: 'relay：写入', en: 'relay: writes' },
    summary: {
      zh: '远程设备的写入要带已批准设备的签名（verifyWrite），本机浏览器的写入标为 local；两者都进 runWrite，受同一组保护并各记一行日志。',
      en: 'Remote writes carry an approved device’s signature (verifyWrite); host browser writes are marked local. Both go through runWrite under the same guards, one log row each.',
    },
    source: 'native/wezdeck-host/remote_write.go (runWrite)',
    items: [
      c('send', '往会话窗格发一条消息', 'Send a message to a session’s pane'),
      c('window.manage', '管理纯 shell 窗口', 'Manage shell windows'),
      c(
        'input.metrics.record',
        '记录已发送网页输入的来源计数',
        'Record provenance counts for submitted Web input',
      ),
      ...deferredWriteCapabilities,
      c(
        'key',
        '发一个按键（Enter、Esc、方向键、选项数字）',
        'Send a key (Enter, Esc, arrows, an option number)',
      ),
      c(
        'reply',
        '回复工单，可选「回复并继续」',
        'Reply to a ticket, optionally continue it',
      ),
      c(
        'attach',
        '在目标仓库的 tmux 窗口里打开工单的 Agent 会话，点选项不够用时接手',
        'Open a ticket’s agent session in a tmux window of its repository, for when a tap is not enough',
      ),
      c(
        'upload',
        '分片上传文件（图片等），发消息或提工单时引用',
        'Upload a file in chunks (an image, say) for a message or ticket to reference',
      ),
      c(
        'sent.action',
        '管理已发送记录（忽略 / 手动确认 / 删除）',
        'Manage a sent message record (dismiss / confirm / delete)',
      ),
      c('clear', '把一条会话标为已读', 'Mark a session as read'),
      c(
        'session.new',
        '在某仓库新开一个会话：新建一个方向的工作站（方向名 + 一行描述）',
        'Start a session in a repository: a new workstation for one direction (name + one-line purpose)',
      ),
      c(
        'session.new.trust',
        '用户确认后只批准该新会话中 Agy 正显示的工作树信任提示',
        'Confirm only the Agy workspace trust prompt currently shown for that new session',
      ),
      c(
        'agent.profile.configure',
        '写入 Kimi API key 与模型到主机独立凭据文件，不回传密钥',
        'Write the Kimi API key and model to the host credential file without returning the key',
      ),
      c(
        'agent.profile.model',
        '为单个受管 Agent profile 保存或清除模型覆盖',
        'Save or clear the model override for one managed agent profile',
      ),
      c(
        'agent.profile.settings',
        '保存智能体备注与停用状态，阻止停用项的新会话和接力',
        'Save an agent note and disabled state; block new sessions and handoffs to disabled profiles',
      ),
      c(
        'repo.agent.set',
        '保存系统默认智能体，或批量保存仓库默认智能体',
        'Save the system default agent or update repository defaults in one batch',
      ),
      c(
        'repo.look.set',
        '保存仓库头像：显示文字、颜色、上传图标或恢复自动（写 repos.json）',
        'Save a repository avatar: text, colour, an uploaded icon or back to auto (repos.json)',
      ),
      c(
        'worktree.describe',
        '改工作站的一行描述（git 分支描述）',
        'Set a workstation’s one-line purpose (its git branch description)',
      ),
      c(
        'worktree.recycle',
        '确认后回收已交付且空闲的工作站，重验 HEAD、Git 与 Agent 状态',
        'After confirmation, reset a delivered idle workstation with fresh HEAD, Git and agent checks',
      ),
      c(
        'worktree.remove',
        '确认后移除无人使用的工作树，保留分支与对话记录',
        'After confirmation, remove an unused checkout while keeping its branch and conversations',
      ),
      c('session.order', '调整仓库内会话顺序', 'Order rows per repo'),
      c('session.tags.update', '管理会话标签', 'Manage session tags'),
      c(
        'session.tag_color.update',
        '设置标签颜色（所有会话共用）',
        'Set a tag colour (shared by every session)',
      ),
      c(
        'session.tag.manage',
        '在所有会话上重命名或删除一个标签',
        'Rename or delete a tag on every session',
      ),
      c(
        'session.follow_up.update',
        '记录会话跟进备注',
        'Record session follow-up notes',
      ),
      c('session.spawn', '会话组：提议与成员', 'Session groups'),
      c(
        'session.inbox',
        '收件箱：已读、处理完、稍后、标星',
        'Inbox: read, archive, snooze, star',
      ),
      c(
        'session.delete',
        '停止并删除一条会话，检查是否可回收空工作树',
        'Stop and delete one session and check whether its empty worktree can be reclaimed',
      ),
      c(
        'session.restart',
        '重启会话所在窗格（等同终端 F5，agent 恢复原会话）或新开全新进程（等同 Ctrl+Shift+n）',
        'Respawn the session pane (the desk F5: the agent resumes) or start a blank agent process (Ctrl+Shift+n)',
      ),
      c(
        'session.switch',
        '已运行目标直接打开；已归档目标通常在同工作目录新窗格恢复，刚清空的 Codex 可原窗格切回',
        'Open a running target, resume archived history in a sibling pane, or switch a just-cleared Codex conversation back in place',
      ),
      c(
        'session.open',
        '按索引键重验原工作树与 Agent profile，再在托管窗格恢复历史会话',
        'Recheck the original worktree and agent profile before resuming a historical conversation',
      ),
      c(
        'session.handoff',
        '跨 agent 接力：本格替换为目标 agent，粘贴接续 brief（不 recycle、不迁 transcript；之后 F5 跟目标 agent）',
        'Cross-agent handoff: replace this pane with the target agent and paste a continuation brief (no recycle, no transcript migrate; later F5 keeps the target)',
      ),
      c(
        'session.autotitle.update',
        '更新后台会话自动标题开关、指定本地 CLI 智能体、扫描周期，或手动重算/解锁单条会话标题',
        'Update background session auto-title settings (enabled, host CLI provider, interval), or trigger a refresh / unlock one session title',
      ),
      c('habit.refresh', '生成周报快照', 'Generate a habit snapshot'),
      c('habit.schedule.update', '修改周报定时器', 'Update the habit timer'),
      c('schedule.control', '管理用户定时任务', 'Manage user scheduled tasks'),
      c(
        'ticket.draft',
        '调用主机本地 AI CLI 将自由文本与截图整理为结构化工单草稿',
        'Structure raw text and screenshots into a ticket draft via a host AI CLI',
      ),
      c(
        'ticket.new',
        '快速或手动开一张本仓 / 跨仓工单（支持附件与后台 AI 整理）',
        'File a quick or manual single-repo / cross-repo ticket (with attachments and background AI enrichment)',
      ),
      c(
        'ticket.close',
        '关闭工单并回收工作树、自动休眠管理会话（ticket close）',
        'Close a ticket, reclaim its worktree, and park its manager session (ticket close)',
      ),
      c(
        'ticket.manager.start',
        '启动或唤醒工单的仓中立顶层管理会话（wezterm_collab_tickets）',
        'Start or resume a ticket’s repo-neutral top-level Manager Session',
      ),
      c(
        'ticket.manager.park',
        '安全休眠闲置的工单管理会话以回收内存（保留完整对话历史）',
        'Safely park an idle ticket Manager Session to free memory while keeping history',
      ),
      c(
        'ticket.manager.send',
        '向工单管理会话发消息（若处于 parked 状态则自动唤醒再投递）',
        'Send a message to a ticket Manager Session (auto-resuming when parked)',
      ),
      c(
        'host.warp.set',
        '切换 One Client 并回读状态',
        'Set and verify One Client status',
      ),
      c(
        'disk.reclaim.start',
        '经已批准设备确认后启动固定的 WSL 磁盘回收任务',
        'Start the fixed WSL disk reclaim job after approved-device confirmation',
      ),
    ],
  },
  relayOtherCapabilities,
  bridgeCapabilities,
]

export { decisions } from './decisions'
export type { Decision } from './decisions'
