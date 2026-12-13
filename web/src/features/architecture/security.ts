// 安全设计 on the architecture page: where each boundary checks what (a
// diagram over the overview's lanes), then threats and the guard against
// each. Keep it true to the code — docs/remote-access.md (auth, signing),
// docs/remote-sessions.md ("Local reads and writes", attachments).
import type { Diagram, Text } from './model'
import { CLOUD, DEVICE, WINDOWS, WSL } from './lanes'

export const securityDiagram: Diagram = {
  id: 'security',
  title: { zh: '信任边界', en: 'Trust boundaries' },
  summary: {
    zh: '配对令牌只负责连上中转；读和写都要主机批准过的设备：每条连接先用设备密钥签名报到，每次写入再单独签名，撤销设备后读写立即失效。本机的正式控制台只连本机入口 wezdeck-host local，Runtime 只回应这个入口；写入到窗格前还有一组统一的保护。',
    en: 'The pairing token only reaches the relay; reading and writing both need a device the host approved — each connection signs in with the device key, each write is signed again, and a revoke cuts both at once. The production console on the host talks only to the local entry, wezdeck-host local, and the Runtime answers only that entry; every write passes the same guards before it reaches a pane.',
  },
  lanes: [DEVICE, CLOUD, WSL, WINDOWS],
  cards: [
    {
      id: 'token',
      lane: 'device',
      row: 0,
      title: { zh: '配对令牌', en: 'Pairing token' },
      sub: { zh: '只能连上中转', en: 'Reaches the relay only' },
      body: {
        zh: '扫码配对后存在这台设备上，用来连上 HostRelay。所有配对过的浏览器共用这一个令牌，所以它本身不代表任何一台设备：只拿到它的人连得上，但什么也看不到（2026-11-24 起）。',
        en: 'Kept on the device after pairing; it joins HostRelay. Every paired browser shares this one token, so it names no device: holding only it gets a connection and nothing to see (since 2026-11-24).',
      },
      impl: {
        zh: 'WebSocket 子协议 token.<secret>；Worker secret RELAY_CLIENT_TOKEN。',
        en: 'WebSocket subprotocol token.<secret>; Worker secret RELAY_CLIENT_TOKEN.',
      },
    },
    {
      id: 'devkey',
      lane: 'device',
      row: 2,
      title: { zh: '设备密钥', en: 'Device key' },
      sub: {
        zh: '不可导出，主机批准后才能读写',
        en: 'Non-extractable; reads and writes after approval',
      },
      body: {
        zh: '浏览器里生成的 ECDSA 密钥，私钥导不出来。设备登记后处于待批准，只能在主机上批准（本机控制台或命令行），relay 不提供批准动作；主机上已有设备后，新设备登记还要凭配对链接里没用过的一次性邀请。每条连接先用它签名报到（device.hello），主机每次读取都核对它是否仍在批准名单里。',
        en: 'An ECDSA key made in the browser whose private half cannot be exported. A registered device waits until it is approved on the host (the console there or the command line); the relay offers no approve action, and once the host has any device a new one registers only with an unused single-use invite from a pairing link; each connection signs in with it (device.hello), and every read checks it is still approved.',
      },
      impl: {
        zh: 'lib/device-key.ts；device.register（remote_device_keys.go consumePairingInvite）→ 本机 remote.device.approve 或 install-remote-relay.sh --approve；relay_auth.go。',
        en: 'lib/device-key.ts; device.register (remote_device_keys.go consumePairingInvite) → local remote.device.approve or install-remote-relay.sh --approve; relay_auth.go.',
      },
    },
    {
      id: 'hostpage',
      lane: 'device',
      row: 4,
      title: { zh: '本机控制台', en: 'Console on the host' },
      sub: {
        zh: '正式站点，直连本机入口',
        en: 'The production site, to the local entry',
      },
      body: {
        zh: '在主机上打开的正式控制台不需要配对，读写都走 127.0.0.1:35793 上的本机入口；它从不直接访问 Runtime。',
        en: 'The production console opened on the host needs no pairing; it reads and writes through the local entry on 127.0.0.1:35793 and never calls the Runtime itself.',
      },
    },
    {
      id: 'auth',
      lane: 'cloud',
      row: 0,
      title: { zh: '令牌校验', en: 'Token check' },
      sub: { zh: '主机、设备各一枚', en: 'One for the host, one for devices' },
      body: {
        zh: '主机和设备用不同的令牌，常量时间比较；令牌没配置时一律拒绝，不会让空值混进来。',
        en: 'The host and devices use different tokens, compared in constant time; an unset token refuses everyone instead of matching an empty value.',
      },
      impl: {
        zh: 'web/src/relay/auth.ts（hostAuthorized、safeEqual）；设备令牌在 web/src/relay/relay-fetch.ts 比对。',
        en: 'web/src/relay/auth.ts (hostAuthorized, safeEqual); the device token is compared in web/src/relay/relay-fetch.ts.',
      },
    },
    {
      id: 'transit',
      lane: 'cloud',
      row: 1,
      title: { zh: '中转可读不可写', en: 'The relay reads, cannot write' },
      sub: { zh: '直连时数据不经手', en: 'Data skips it once direct' },
      body: {
        zh: '直连后数据走 WebRTC（DTLS 加密），不经 Cloudflare；但建连的握手经它转发，控制中转的一方仍可能截看内容。无论直连还是中转，它都伪造不了设备签名，也重放不了旧请求。',
        en: 'Once direct, data goes over WebRTC (DTLS) and skips Cloudflare, but the handshake passes through it, so whoever controls the relay could still read content. Direct or relayed, it cannot forge a device signature or replay an old request.',
      },
      impl: {
        zh: 'web/src/relay/host-relay.ts；签名覆盖原文，主机只用签名里的 action / args。',
        en: 'web/src/relay/host-relay.ts; the signature covers the exact payload and the host uses only the signed action / args.',
      },
    },
    {
      id: 'runtime',
      lane: 'windows',
      row: 3,
      title: {
        zh: 'Runtime 只服务本机入口',
        en: 'The Runtime serves the entry only',
      },
      sub: {
        zh: '四项读取与三个动作，带 Origin 的读取拒绝',
        en: 'Four reads, three actions; reads with an Origin refused',
      },
      body: {
        zh: '只监听 127.0.0.1，Host 不是本机回环名返回 421；HTTP 只剩 health、输入法与浏览器的四项读取和 sessions/focus、sessions/focus_window、vscode/focus_or_open 三个动作（禁用 code_command）。浏览器发来的读取（带 Origin）一律 403，动作再按白名单来源校验一次；剪贴板与 Chrome 仅走命名管道（WSL 脚本经 wezdeck-runtime-cli.exe 调用）。',
        en: 'Listens on 127.0.0.1 only; a Host that is not a loopback name gets 421. HTTP is down to health, the four input-method and browser reads, and the three actions sessions/focus, sessions/focus_window and vscode/focus_or_open (rejecting code_command). A read from a browser (with an Origin) gets 403, and actions check the allowlisted origin once more; clipboard and Chrome stay named-pipe-only (WSL scripts call them through wezdeck-runtime-cli.exe).',
      },
      impl: {
        zh: 'RuntimeWebServer.cs IsLoopbackHost、HandleHttpAsync、HandleActionAsync。',
        en: 'RuntimeWebServer.cs IsLoopbackHost, HandleHttpAsync, HandleActionAsync.',
      },
    },
    {
      id: 'verify',
      lane: 'wsl',
      row: 1,
      title: { zh: '验签', en: 'Signature check' },
      sub: {
        zh: '已批准设备、±2 分钟、nonce',
        en: 'Approved device, ±2 min, nonce',
      },
      body: {
        zh: '签名不对、设备没批准、时间偏差超过 2 分钟或 nonce 用过，都直接拒绝。用过的 nonce 写到磁盘，relay 重启后也不能重放。',
        en: 'A bad signature, an unapproved device, a clock off by more than 2 min or a used nonce is refused; used nonces are kept on disk, so a relay restart reopens nothing.',
      },
      impl: {
        zh: 'remote_device_keys.go verifyWrite；nonce_store.go。',
        en: 'remote_device_keys.go verifyWrite; nonce_store.go.',
      },
    },
    {
      id: 'guards',
      lane: 'wsl',
      row: 2,
      title: { zh: '写入保护', en: 'Write guards' },
      sub: { zh: '两条路进同一组保护', en: 'Both ways in, one set of guards' },
      body: {
        zh: '按键只走白名单（Enter、Esc、方向、数字、Ctrl+C 等）；消息粘贴前去掉控制字符，不能借粘贴按键；只写会话自己的窗格；终端 10 秒内有人输入就等一等。',
        en: 'Keys come from an allowlist (Enter, Esc, arrows, digits, Ctrl+C…); message text loses its control characters before the paste, so it cannot press keys; only the session’s own pane is written; a write waits while the desk was used in the last 10 s.',
      },
      impl: {
        zh: 'remote_write.go runWrite；remote_writes.go allowedKeys、deskIdle 检查；paste_safe.go。',
        en: 'remote_write.go runWrite; remote_writes.go allowedKeys and the deskIdle check; paste_safe.go.',
      },
    },
    {
      id: 'loopback',
      lane: 'wsl',
      row: 4,
      title: { zh: '本机入口门禁', en: 'Local entry gate' },
      sub: {
        zh: '只听回环，校验 Host 与来源',
        en: 'Loopback, Host and origin checked',
      },
      body: {
        zh: '只监听 127.0.0.1；Host 不是本机回环名就返回 421，防 DNS rebinding；跨源请求的来源不在白名单就返回 403。',
        en: 'Listens on 127.0.0.1 only; a Host that is not a loopback name gets 421 (DNS rebinding); a cross-origin request from an origin off the allowlist gets 403.',
      },
      impl: {
        zh: 'internal/localhttp/server.go ServeHTTP（loopbackHost、originAllowed）。',
        en: 'internal/localhttp/server.go ServeHTTP (loopbackHost, originAllowed).',
      },
    },
    {
      id: 'writeorigin',
      lane: 'wsl',
      row: 3,
      title: { zh: '本机写入', en: 'Local writes' },
      sub: {
        zh: '只认正式站点，开发环境只读',
        en: 'Production only; dev servers read',
      },
      body: {
        zh: '会话写入与 Windows 动作都必须带白名单里的非回环来源：本地开发端口（默认 35790）只能读。只收 JSON，请求体限额防大包；Windows 动作检查后再连同来源转给 Runtime。',
        en: 'Session writes and Windows actions both require an allowlisted non-loopback origin: local dev servers (default port 35790) read only. JSON only, with bounded request bodies; a Windows action is checked here, then forwarded to the Runtime with its origin.',
      },
      impl: {
        zh: 'internal/localhttp/server.go writeOriginAllowed；desktop.go desktopAction。',
        en: 'internal/localhttp/server.go writeOriginAllowed; desktop.go desktopAction.',
      },
    },
    {
      id: 'files',
      lane: 'wsl',
      row: 5,
      title: { zh: '文件与范围', en: 'Files and scope' },
      sub: {
        zh: '只读自己的目录，不解码图片',
        en: 'Own directory only; no decoding',
      },
      body: {
        zh: '附件只接受上传目录里的 img-* / file-* 文件名，不接受路径；主机不解压附件；对话图片只限列表里的会话；主机不解码图片；工单只能发往白名单仓库，新会话只能开在已知仓库。',
        en: 'Attachments are bare img-* / file-* names in the uploads directory, never paths; the host unpacks no archive; transcript images only for listed sessions; the host decodes no image; tickets go only to allowlisted repositories and sessions start only in known ones.',
      },
      impl: {
        zh: 'remote_upload_get.go、remote_image.go、ticket_new.go（ticket.targets）、session_new.go（repos）。',
        en: 'remote_upload_get.go, remote_image.go, ticket_new.go (ticket.targets), session_new.go (repos).',
      },
    },
  ],
  links: [
    {
      from: 'token',
      to: 'auth',
      label: { zh: '配对令牌', en: 'pairing token' },
    },
    { from: 'auth', to: 'transit' },
    {
      from: 'devkey',
      to: 'transit',
      label: { zh: '签名写入', en: 'signed write' },
    },
    { from: 'transit', to: 'verify' },
    { from: 'verify', to: 'guards' },
    {
      from: 'hostpage',
      to: 'loopback',
      label: { zh: '127.0.0.1', en: '127.0.0.1' },
    },
    { from: 'loopback', to: 'writeorigin' },
    { from: 'writeorigin', to: 'guards' },
    {
      from: 'writeorigin',
      to: 'runtime',
      label: { zh: 'Windows 动作', en: 'Windows actions' },
    },
    { from: 'loopback', to: 'files', kind: 'data' },
  ],
}

export type Threat = { threat: Text; guard: Text; impl: Text }

export const threats: Array<Threat> = [
  {
    threat: { zh: '配对链接或令牌泄露', en: 'The pairing link or token leaks' },
    guard: {
      zh: '只能连上中转，什么也读不到：读取要已批准设备签名报到，写入还要逐条签名，私钥导不出浏览器；主机上已有设备后，旧链接也不能再登记新设备。',
      en: 'It only reaches the relay and reads nothing: reads need an approved device that signed in, writes are signed one by one, and the private key never leaves the browser; once the host has a device, an old link cannot register another.',
    },
    impl: {
      zh: 'relay_auth.go readAllowed；remote_device_keys.go verifyWrite、consumePairingInvite；lib/device-key.ts。',
      en: 'relay_auth.go readAllowed; remote_device_keys.go verifyWrite, consumePairingInvite; lib/device-key.ts.',
    },
  },
  {
    threat: {
      zh: '中转链路被窥探或篡改',
      en: 'The relay path is watched or tampered with',
    },
    guard: {
      zh: '直连时 DTLS 加密且数据不经 Cloudflare（握手仍经它转发）；中转时内容可见，但签名覆盖原文，改不了，也重放不了（±2 分钟 + 落盘的 nonce）。',
      en: 'Direct links are DTLS and their data skips Cloudflare (the handshake still passes through it); on the relay content is visible but signed over the exact payload, so it cannot be changed or replayed (±2 min + nonces on disk).',
    },
    impl: {
      zh: 'remote_device_keys.go verifyWrite；nonce_store.go。',
      en: 'remote_device_keys.go verifyWrite; nonce_store.go.',
    },
  },
  {
    threat: {
      zh: '冒充主机连上 HostRelay',
      en: 'Impersonating the host at HostRelay',
    },
    guard: {
      zh: '主机令牌独立于设备令牌；令牌未配置时一律拒绝。',
      en: 'The host token is separate from the device token; an unset token refuses everyone.',
    },
    impl: {
      zh: 'relay/auth.ts hostAuthorized。',
      en: 'relay/auth.ts hostAuthorized.',
    },
  },
  {
    threat: {
      zh: '消息里夹带按键（粘贴注入）',
      en: 'Keys smuggled inside a message (paste injection)',
    },
    guard: {
      zh: '粘贴前去掉 ESC 等控制字符，提前结束粘贴的序列变成普通文本；按键只走白名单。',
      en: 'ESC and other control characters are dropped before the paste, so an early paste-end becomes plain text; keys only from the allowlist.',
    },
    impl: {
      zh: 'paste_safe.go；remote_writes.go allowedKeys。',
      en: 'paste_safe.go; remote_writes.go allowedKeys.',
    },
  },
  {
    threat: {
      zh: '恶意网页经 DNS rebinding 读本机',
      en: 'A web page reads the host through DNS rebinding',
    },
    guard: {
      zh: '本机入口与 Runtime 都只回应 Host 为本机回环名的请求，其余 421。',
      en: 'The local entry and the Runtime answer only a loopback Host; anything else gets 421.',
    },
    impl: {
      zh: 'localhttp/server.go loopbackHost；RuntimeWebServer.cs IsLoopbackHost。',
      en: 'localhttp/server.go loopbackHost; RuntimeWebServer.cs IsLoopbackHost.',
    },
  },
  {
    threat: {
      zh: '本机其他网页或开发服务器往 Agent 里写',
      en: 'Another page or dev server on the host writes to an agent',
    },
    guard: {
      zh: '本机写入只认正式站点来源，localhost 开发环境只读；只收 JSON，表单提交写不进来。',
      en: 'Local writes accept the production origin only; localhost dev servers read; JSON only, so a form post cannot write.',
    },
    impl: {
      zh: 'localhttp/server.go writeOriginAllowed。',
      en: 'localhttp/server.go writeOriginAllowed.',
    },
  },
  {
    threat: {
      zh: '借附件或图片读任意文件',
      en: 'Reading any file through an attachment or image',
    },
    guard: {
      zh: '只接受上传目录里的 img-* / file-* 裸文件名；对话图片只限列表里的会话。',
      en: 'Only bare img-* / file-* names inside the uploads directory; transcript images only for listed sessions.',
    },
    impl: {
      zh: 'remote_upload_get.go；remote_image.go。',
      en: 'remote_upload_get.go; remote_image.go.',
    },
  },
  {
    threat: {
      zh: '一张图片撑爆主机内存',
      en: 'One image exhausts the host’s memory',
    },
    guard: {
      zh: '主机不解码图片，只发字节；缩略图由浏览器生成。',
      en: 'The host decodes no image and sends bytes only; the browser makes thumbnails.',
    },
    impl: {
      zh: 'remote_upload_get.go serveImage；lib/upload-image.ts。',
      en: 'remote_upload_get.go serveImage; lib/upload-image.ts.',
    },
  },
  {
    threat: {
      zh: '网页端和终端同时输入',
      en: 'The web console and the desk type at once',
    },
    guard: {
      zh: '只写会话自己的窗格，不另起进程；终端 10 秒内有输入，网页端倒计时后再发。',
      en: 'Only the session’s own pane, never a second process; after input at the desk in the last 10 s the web console counts down and retries.',
    },
    impl: {
      zh: 'remote_writes.go（deskIdle，常量在 remote_session.go）。',
      en: 'remote_writes.go (deskIdle, constant in remote_session.go).',
    },
  },
  {
    threat: { zh: '把活儿派到任意目录', en: 'Sending work to any directory' },
    guard: {
      zh: '工单只能发往配置里的白名单仓库；新会话只能开在已知仓库。',
      en: 'Tickets go only to the configured allowlist; new sessions only in known repositories.',
    },
    impl: {
      zh: 'ticket_new.go（ticket.targets）；session_new.go（repos）。',
      en: 'ticket_new.go (ticket.targets); session_new.go (repos).',
    },
  },
  {
    threat: {
      zh: '超大或很慢的请求拖住本机入口',
      en: 'Huge or slow requests stall the local entry',
    },
    guard: {
      zh: '写入请求体读之前限制 256 KB（Windows 动作 64 KB）；每个请求有超时，Runtime 挂起时健康检查不等它，只用后台缓存的结果。',
      en: 'Write bodies are capped at 256 KB before reading (Windows actions 64 KB); every request has a timeout, and health never waits on a hanging Runtime, answering from a result cached in the background.',
    },
    impl: {
      zh: 'localhttp/server.go readCapped；desktop.go desktopReady。',
      en: 'localhttp/server.go readCapped; desktop.go desktopReady.',
    },
  },
  {
    threat: {
      zh: '日志与设备记录被本机其他用户读到',
      en: 'Other local users read logs or device records',
    },
    guard: {
      zh: 'relay.log、设备与 nonce 文件都是 0600。',
      en: 'relay.log, the device store and the nonce file are 0600.',
    },
    impl: {
      zh: 'internal/hostlog/hostlog.go（日志以 0600 打开）；saveDevices；nonce_store.go。',
      en: 'internal/hostlog/hostlog.go (logs opened 0600); saveDevices; nonce_store.go.',
    },
  },
  {
    threat: {
      zh: '往控制台页面里注入脚本',
      en: 'A script injected into the console page',
    },
    guard: {
      zh: '页面持有能签任何写入的设备密钥，所以脚本 CSP 强制执行：每次请求一个 nonce，只有带它的脚本能跑；被拦下的脚本上报到 /relay/csp-report。另禁止被嵌入框架、插件、改 <base> 和表单劫持。',
      en: 'The page holds a device key that can sign any write, so the script CSP is enforced: one nonce per request, and only scripts carrying it run; a blocked one reports to /relay/csp-report. Framing, plugins, <base> and form hijacks are refused too.',
    },
    impl: {
      zh: 'web/src/security-headers.ts（scriptPolicy、withCspNonce）；server.ts；relay/csp-report.ts。',
      en: 'web/src/security-headers.ts (scriptPolicy, withCspNonce); server.ts; relay/csp-report.ts.',
    },
  },
  {
    threat: {
      zh: '有人能部署站点（已接受的风险）',
      en: 'Someone who can deploy the site (accepted risk)',
    },
    guard: {
      zh: '没有技术防线：能部署 wezdeck.yuns.love 的人（Cloudflare 账号、API 令牌、web 构建依赖）就能控制这台主机，因为同源脚本既能本机写入，也能调用浏览器里的设备私钥签名。设备签名防的是其他来源伪造，防不了恶意部署；要守住这些账号（两步验证、只限本 zone Workers 的 API 令牌）。',
      en: 'No technical guard: whoever can deploy wezdeck.yuns.love (the Cloudflare account, its API token, the web build’s dependencies) controls this host, since its same-origin script writes locally and can sign with the browser’s device key. Device signatures stop forgery from other origins, not a malicious deploy; guard those accounts (2FA, an API token scoped to this zone’s Workers).',
    },
    impl: {
      zh: '见 docs/remote-access.md「Accepted risk」。',
      en: 'See docs/remote-access.md, “Accepted risk”.',
    },
  },
]
