// Intent → input mapping for ux-patrol (docs/ux-patrol.md, Intents).
// Scenarios say what a person wants; desktop gets mouse and keyboard,
// mobile gets touch. Clicks and taps pass the never_click guard first.
import { isForbidden } from './guard.mjs'

const sleep = (page, ms) => page.waitForTimeout(ms)

async function center(page, selector) {
  const el = await page.waitForSelector(selector, { state: 'visible', timeout: 10000 })
  await el.scrollIntoViewIfNeeded().catch(() => {})
  const box = await el.boundingBox()
  if (!box) throw new Error(`no box for ${selector}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function guarded(ctx, selector) {
  const rule = await isForbidden(ctx.page, selector, ctx.scenario.readonly?.never_click)
  if (rule) {
    ctx.blocked.push({ kind: 'click', method: 'UI', url: `${selector} (${rule})`, t: Date.now() })
    return false
  }
  return true
}

async function touchDrag(ctx, from, dx, dy, steps = 18) {
  const { cdp, page } = ctx
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }] })
    await sleep(page, 16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function tapOrClick(ctx, selector) {
  if (!(await guarded(ctx, selector))) return { blocked: selector }
  const p = await center(ctx.page, selector)
  if (ctx.device.touch) await ctx.page.touchscreen.tap(p.x, p.y)
  else {
    await ctx.page.mouse.move(p.x, p.y, { steps: 5 })
    await sleep(ctx.page, 80)
    await ctx.page.mouse.down()
    await sleep(ctx.page, 90)
    await ctx.page.mouse.up()
  }
  return null
}

const INTENTS = {
  async wait(ctx, arg) {
    if (typeof arg === 'number') return sleep(ctx.page, arg)
    if (arg?.networkidle) await ctx.page.waitForLoadState('networkidle', { timeout: arg.networkidle }).catch(() => {})
    if (arg?.selector) await ctx.page.waitForSelector(arg.selector, { timeout: arg.timeout || 10000 })
    if (arg?.ms) await sleep(ctx.page, arg.ms)
  },
  async goto(ctx, arg) {
    await ctx.page.goto(arg, { waitUntil: 'load', timeout: 30000 })
  },
  async scroll(ctx, arg = {}) {
    const { page, cdp, device } = ctx
    const times = arg.times || 1
    for (let i = 0; i < times; i++) {
      if (arg.to === 'top') {
        await page.evaluate(() => scrollTo({ top: 0 }))
      } else if (device.touch && ctx.realTouch) {
        // headed Chrome synthesizes the touch drag and fling on vsync
        await cdp.send('Input.synthesizeScrollGesture', {
          x: Math.round(device.width / 2), y: Math.round(device.height * 0.8),
          yDistance: -Math.round(device.height * 0.6), speed: arg.speed === 'fast' ? 2400 : 1200, gestureSourceType: 'touch',
        })
      } else if (device.touch) {
        // headless ignores synthesized touch: dispatch the drag event by event
        await touchDrag(ctx, { x: device.width / 2, y: device.height * 0.8 }, 0, -device.height * 0.6)
      } else {
        await cdp.send('Input.synthesizeScrollGesture', {
          x: Math.round(device.width / 2), y: Math.round(device.height / 2),
          yDistance: -Math.round(device.height * 0.8), speed: arg.speed === 'fast' ? 3000 : 1200, gestureSourceType: 'mouse',
        })
      }
      await sleep(page, 400)
    }
  },
  async reveal(ctx, selector) {
    if (ctx.device.touch) return tapOrClick(ctx, selector)
    const p = await center(ctx.page, selector)
    await ctx.page.mouse.move(p.x, p.y, { steps: 8 })
    return null
  },
  open: (ctx, selector) => tapOrClick(ctx, selector),
  async close(ctx, selector) {
    if (selector) return tapOrClick(ctx, selector)
    await ctx.page.keyboard.press('Escape')
    return null
  },
  async 'focus-input'(ctx, selector) {
    const r = await tapOrClick(ctx, selector)
    if (r) return r
    if (ctx.device.touch) {
      // P1.5 shrinks the visual viewport to a keyboard height; P0 only focuses
      return { note: 'keyboard simulation not implemented' }
    }
    return null
  },
  async swipe(ctx, arg) {
    const p = await center(ctx.page, arg.target)
    const d = arg.distance || 240
    const dir = { up: [0, -d], down: [0, d], left: [-d, 0], right: [d, 0] }[arg.direction || 'up']
    await touchDrag(ctx, p, dir[0], dir[1], 12)
    return null
  },
  async key(ctx, key) {
    await ctx.page.keyboard.press(key)
    return null
  },
  async 'tab-through'(ctx, n = 10) {
    for (let i = 0; i < n; i++) { await ctx.page.keyboard.press('Tab'); await sleep(ctx.page, 120) }
    return null
  },
  async dwell(ctx, ms) {
    await sleep(ctx.page, ms)
  },
  async snapshot() {
    return null
  },
}

export async function runStep(ctx, intent, arg) {
  const fn = INTENTS[intent]
  if (!fn) {
    ctx.skipped.push({ intent, reason: 'unknown intent' })
    return { skipped: 'unknown intent' }
  }
  return fn(ctx, arg)
}
