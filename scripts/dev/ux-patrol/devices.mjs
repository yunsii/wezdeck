// Built-in device profiles for ux-patrol (docs/ux-patrol.md, Devices and
// interaction). A profile is applied as a whole: viewport, DPR, UA plus
// matching Client Hints, touch, hover/pointer media and throttling. The
// Chrome major in UA and hints follows the launched browser.

export const NETWORKS = {
  fast4g: { latency: 60, downloadThroughput: 9_000_000 / 8, uploadThroughput: 1_500_000 / 8 },
  '4g': { latency: 150, downloadThroughput: 4_000_000 / 8, uploadThroughput: 1_000_000 / 8 },
  slow4g: { latency: 300, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8 },
}

const desktop = (width, height, dpr, cpu, net) => ({
  class: 'desktop', engine: 'chromium', width, height, dpr, touch: false, cpu, net,
  os: 'windows',
})
// mobile CPU is a calibrated tier (calibrate.mjs); `cpu` is the fallback
// multiplier when calibration fails, and is reported as such
const android = (width, height, dpr, cpuTarget, cpu, net, model) => ({
  class: 'mobile', engine: 'chromium', width, height, dpr, touch: true, cpu_target: cpuTarget, cpu, net,
  os: 'android', model,
})

export const DEVICES = {
  'desktop-1440': desktop(1440, 900, 1, 1, null),
  'laptop-1280': desktop(1280, 800, 2, 2, 'fast4g'),
  'wide-1920': desktop(1920, 1080, 1, 1, null),
  'android-mid': android(412, 915, 2.625, 'mid', 4, '4g', 'Pixel 8'),
  'android-low': android(360, 800, 3, 'low', 6, 'slow4g', 'SM-A155F'),
  iphone: { class: 'mobile', engine: 'webkit', width: 393, height: 852, dpr: 3, touch: true, cpu: 4, net: '4g', os: 'ios' },
}

/** UA string and Emulation.setUserAgentOverride params for a Chromium profile. */
export function userAgentFor(device, chromeVersion) {
  const major = String(chromeVersion).split('.')[0]
  const full = `${major}.0.0.0`
  const brands = [
    { brand: 'Chromium', version: major },
    { brand: 'Google Chrome', version: major },
    { brand: 'Not.A/Brand', version: '99' },
  ]
  if (device.os === 'android') {
    const ua = `Mozilla/5.0 (Linux; Android 14; ${device.model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${full} Mobile Safari/537.36`
    return {
      userAgent: ua,
      platform: 'Linux armv8l',
      userAgentMetadata: {
        brands, fullVersion: full, platform: 'Android', platformVersion: '14.0.0',
        architecture: '', model: device.model, mobile: true,
      },
    }
  }
  const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${full} Safari/537.36`
  return {
    userAgent: ua,
    platform: 'Win32',
    userAgentMetadata: {
      brands, fullVersion: full, platform: 'Windows', platformVersion: '15.0.0',
      architecture: 'x86', model: '', mobile: false,
    },
  }
}

/** Apply the CDP half of a profile to one page session (before navigation). */
export async function applyProfile(cdp, device, chromeVersion, theme) {
  await cdp.send('Emulation.setUserAgentOverride', userAgentFor(device, chromeVersion))
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'hover', value: device.touch ? 'none' : 'hover' },
      { name: 'any-hover', value: device.touch ? 'none' : 'hover' },
      { name: 'pointer', value: device.touch ? 'coarse' : 'fine' },
      { name: 'any-pointer', value: device.touch ? 'coarse' : 'fine' },
      { name: 'prefers-color-scheme', value: theme || 'light' },
    ],
  })
  if (device.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: device.cpu })
  if (device.net) {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NETWORKS[device.net] })
  }
}

/** What the page itself reports; compared with the profile before step one. */
export const PAGE_DEVICE_PROBE = () => ({
  uaMobile: navigator.userAgentData ? navigator.userAgentData.mobile : null,
  uaHasMobile: /Mobile/.test(navigator.userAgent),
  hoverNone: matchMedia('(hover: none)').matches,
  coarse: matchMedia('(pointer: coarse)').matches,
  touchPoints: navigator.maxTouchPoints,
  screenWidth: screen.width,
  innerWidth,
  dpr: devicePixelRatio,
})

export function checkDevice(device, seen) {
  const mobile = device.class === 'mobile'
  const problems = []
  if (seen.uaMobile !== mobile) problems.push(`navigator.userAgentData.mobile=${seen.uaMobile}`)
  if (seen.uaHasMobile !== mobile) problems.push('UA string mobile token mismatch')
  if (seen.hoverNone !== device.touch) problems.push(`(hover: none)=${seen.hoverNone}`)
  if (seen.coarse !== device.touch) problems.push(`(pointer: coarse)=${seen.coarse}`)
  if (device.touch && !(seen.touchPoints > 0)) problems.push('maxTouchPoints=0')
  if (seen.screenWidth !== device.width) problems.push(`screen.width=${seen.screenWidth}`)
  if (Math.abs(seen.dpr - device.dpr) > 0.01) problems.push(`devicePixelRatio=${seen.dpr}`)
  return problems
}
