// ego head for repro-session.sh (which prepends `const CFG = {...}` and
// appends body.mjs): one named task space, Page p1. `page` here is ego's own
// Page; body.mjs uses only what this head and head-playwright.mjs both give:
// goto, evaluate, cdp, fill, press, click, waitForFunction, waitForTimeout.
// ego cannot read the shell's environment or files, so everything comes in
// through CFG; output goes to stdout as `F` / `E` / `R` lines.
let task
try {
  task = await taskSpace(CFG.space)
} catch {
  task = CFG.profile
    ? await taskSpace(CFG.space, { profileId: CFG.profile })
    : await taskSpace(CFG.space)
}
console.log('SPACE ' + task.spaceId)
const page = task.page('p1')
// a same-URL goto is a hash change on the old document: leave it first
await page.goto('about:blank')
const finish = async () => {
  await page.cdp('Emulation.clearDeviceMetricsOverride')
  await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false })
}
