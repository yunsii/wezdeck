const colorTokens = [
  '--brand-deck',
  '--brand-surface',
  '--brand-key',
  '--brand-edge',
  '--brand-border',
  '--list-row-accent',
  '--message-user-bg',
  '--message-user-text',
  '--message-user-edge',
  '--message-agent-bg',
  '--message-agent-text',
  '--toast-bg',
  '--toast-text',
  '--toast-description',
  '--toast-action-bg',
  '--toast-action-text',
  '--entry-button-bg',
  '--entry-button-text',
  '--entry-button-edge',
  '--submit-button-bg',
  '--submit-button-text',
]

const styleId = 'wezdeck-theme-debug'

// The diagnostics payload can set only known color tokens to hex colors.
// A blank palette clears the temporary stylesheet.
export function themeDebugDeclarations(colors: unknown) {
  if (!colors || typeof colors !== 'object' || Array.isArray(colors))
    return null
  const declarations = []

  for (const [name, color] of Object.entries(colors)) {
    if (
      !colorTokens.includes(name) ||
      typeof color !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(color)
    )
      return null

    declarations.push(`${name}: ${color}`)
  }

  return declarations.join('; ')
}

export function applyThemeDebug(colors: unknown) {
  const declarations = themeDebugDeclarations(colors)
  if (declarations === null) return { skipped: 'invalid theme colors' }
  if (document.visibilityState !== 'visible') return { skipped: 'page hidden' }
  if (document.documentElement.dataset.theme !== 'dark')
    return { skipped: 'dark theme required' }

  document.getElementById(styleId)?.remove()
  if (declarations) {
    const style = document.createElement('style')
    style.id = styleId
    style.textContent = `html[data-theme='dark'] [data-deck] { ${declarations} }`
    document.head.append(style)
  }

  const deck = document.querySelector('[data-deck]')
  const computed = deck && getComputedStyle(deck)
  return {
    ok: true,
    colors: Object.fromEntries(
      Object.keys(colors as object).map((name) => [
        name,
        computed?.getPropertyValue(name).trim(),
      ]),
    ),
  }
}
