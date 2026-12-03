// Scenario body for repro-session.sh, after a head (head-ego.mjs /
// head-playwright.mjs) that defines `page` and `finish`. Uses only goto,
// evaluate, cdp, fill, press, click, waitForFunction, waitForTimeout, so the
// same run works in either browser.
//
// The clock is shared with the shell: CFG.epoch (ms since 1970) is when the
// transcript replay starts on the host; CFG.sends are composer sends at
// `at` ms after it, as the person sent them. The page records every
// animation frame that changed (scroller, message count, pending bubbles,
// the newest user messages) and prints them as `F <json>` lines.
await page.cdp('Emulation.setDeviceMetricsOverride', {
  width: CFG.w,
  height: CFG.h,
  deviceScaleFactor: CFG.dpr,
  mobile: CFG.mobile,
})
await page.cdp('Emulation.setTouchEmulationEnabled', {
  enabled: CFG.mobile,
  maxTouchPoints: 5,
})
const hasText = (text) =>
  page.waitForFunction(
    (wanted) => document.body?.innerText.includes(wanted),
    text,
    { timeout: 40000 },
  )
if (CFG.sends.length) {
  // writes need an approved device; the shell approves this stack's
  // pending requests as they come in
  await page.goto(`${CFG.base}/zh/console/me/writing?remote=1#pair=${CFG.token}`)
  await hasText('申请授权')
  await page.click('button:has-text("申请授权")')
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000)
    if (await page.evaluate(() => document.body.innerText.includes('已获批')))
      break
    await page.click('button:has-text("重新检查")').catch(() => {})
  }
  console.log('E ' + JSON.stringify({ t: Date.now(), kind: 'approved' }))
}
await page.goto(
  `${CFG.base}/zh/console/sessions/${CFG.id}?remote=1#pair=${CFG.token}`,
  { timeout: 30000 },
)
await page.waitForFunction(
  () => document.querySelector('[data-chat-start]')?.closest('.overflow-y-auto'),
  undefined,
  { timeout: 40000 },
)
await page.evaluate((epoch) => {
  const el = document
    .querySelector('[data-chat-start]')
    .closest('.overflow-y-auto')
  // position of the row, opacity of what fades: a message's bubble animates
  // inside its row (chat-settle / chat-in), the row itself stays at 1
  const box = (node) => {
    const r = node.getBoundingClientRect()
    const face =
      node.querySelector('.chat-settle, .chat-in, .chat-pending-in') ??
      node.firstElementChild ??
      node
    return [
      Math.round(r.top),
      Math.round(r.height),
      Number(getComputedStyle(face).opacity).toFixed(2),
    ]
  }
  // one frame: [ms since epoch, scrollTop, gap to the end, scrollHeight,
  // messages drawn, pending bubbles, newest user messages, turn line]
  const read = () => [
    Date.now() - epoch,
    Math.round(el.scrollTop),
    Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    Math.round(el.scrollHeight),
    el.querySelectorAll('[data-msg]').length,
    [...document.querySelectorAll('[data-pending]')].map((node) => [
      node.textContent.slice(0, 16),
      ...box(node),
    ]),
    [...el.querySelectorAll('[data-role=user]')]
      .slice(-3)
      .map((node) => [
        node.getAttribute('data-msg'),
        node.textContent.slice(0, 16),
        ...box(node),
      ]),
    (() => {
      const turn = document.querySelector('[role=status][data-activity]')
      if (!turn) return []
      const r = turn.parentElement.getBoundingClientRect()
      return [Math.round(r.top), Math.round(r.height), turn.textContent.slice(0, 24)]
    })(),
  ]
  // read what was painted: in a rAF callback the frame's layout and its
  // ResizeObserver corrections have not run yet (a box snapped there looked
  // 77 px short in a frame that never showed); a task posted from rAF runs
  // after that frame's paint
  window.__frames = []
  let last = ''
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    const now = read()
    const key = JSON.stringify(now.slice(1))
    if (key !== last) window.__frames.push(now)
    last = key
    requestAnimationFrame(frame)
  }
  const frame = () => channel.port2.postMessage(0)
  requestAnimationFrame(frame)
}, CFG.epoch)
const until = async (at) => {
  const wait = CFG.epoch + at - Date.now()
  if (wait > 0) await page.waitForTimeout(wait)
}
const swipe = async () => {
  const r = await page.evaluate(() => {
    const b = document
      .querySelector('[data-chat-start]')
      .closest('.overflow-y-auto')
      .getBoundingClientRect()
    return { x: b.x + b.width / 2, y: b.y }
  })
  if (!CFG.mobile) {
    // a desktop snapshot (fine pointer): one trackpad flick up over the
    // conversation — a run of small wheel deltas, as a precision touchpad
    // (or a Pad's trackpad through remote control) sends them
    console.log('E ' + JSON.stringify({ t: Date.now() - CFG.epoch, kind: 'wheel' }))
    for (let i = 0; i < 10; i++) {
      await page.cdp('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: r.x,
        y: r.y + 200,
        deltaX: 0,
        deltaY: -20,
      })
      await page.waitForTimeout(16)
    }
    return
  }
  const touch = (type, y) =>
    page.cdp('Input.dispatchTouchEvent', {
      type,
      touchPoints: y === undefined ? [] : [{ x: r.x, y }],
    })
  await touch('touchStart', r.y + 150)
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', r.y + 150 + 30 * i)
    await page.waitForTimeout(16)
  }
  await touch('touchEnd')
}
// a fast flick that coasts on: Chromium's own fling after the finger lifts
// (preventFling false), which a run of touchMove events never starts
const fling = async () => {
  const r = await page.evaluate(() => {
    const b = document
      .querySelector('[data-chat-start]')
      .closest('.overflow-y-auto')
      .getBoundingClientRect()
    return { x: b.x + b.width / 2, y: b.y + b.height / 3 }
  })
  console.log('E ' + JSON.stringify({ t: Date.now() - CFG.epoch, kind: 'fling' }))
  await page.cdp('Input.synthesizeScrollGesture', {
    x: Math.round(r.x),
    y: Math.round(r.y),
    yDistance: 300,
    speed: 2500,
    gestureSourceType: 'default',
    preventFling: false,
  })
}
await until(0)
console.log('E ' + JSON.stringify({ t: 0, kind: 'start' }))
if (CFG.scenario === 'fling')
  for (let i = 0; i < CFG.swipes; i++) {
    await fling()
    await page.waitForTimeout(1200)
  }
if (CFG.scenario === 'scroll-up')
  for (let i = 0; i < CFG.swipes; i++) {
    await swipe()
    await page.waitForTimeout(350)
  }
for (const send of CFG.sends) {
  await until(send.at)
  await page.fill('textarea#session-composer', send.text)
  await page.press('textarea#session-composer', 'Control+Enter')
  console.log(
    'E ' + JSON.stringify({ t: Date.now() - CFG.epoch, kind: 'send', text: send.text.slice(0, 16) }),
  )
}
await until(CFG.recordMs)
const frames = await page.evaluate(() => window.__frames)
for (const f of frames) console.log('F ' + JSON.stringify(f))
await finish()
console.log('R done')
