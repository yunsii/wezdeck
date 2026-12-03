const colorTokens = [
  '--brand-deck',
  '--brand-surface',
  '--brand-text',
  '--brand-muted',
  '--brand-label',
  '--brand-key',
  '--brand-edge',
  '--brand-border',
  '--brand-running',
  '--brand-waiting',
  '--brand-done',
  '--brand-done-soft',
  '--brand-error',
  '--brand-violet',
  '--status-running-ink',
  '--status-waiting-ink',
  '--status-done-ink',
  '--status-error-ink',
  '--on-running',
  '--on-waiting',
  '--on-done',
  '--on-error',
  '--segment-track',
  '--segment-thumb',
  '--agent-claude',
  '--agent-codex',
  '--agent-grok',
  '--agent-agy',
  '--glass-tint',
  '--glass-fallback',
  '--list-row-accent',
  '--row-selected',
  '--on-row-selected',
  '--on-row-selected-muted',
  '--message-user-bg',
  '--message-user-text',
  '--message-user-edge',
  '--message-agent-bg',
  '--message-agent-text',
  '--notice-bg',
  '--notice-edge',
  '--notice-text',
  '--notice-action-bg',
  '--notice-info',
  '--notice-success',
  '--notice-warning',
  '--notice-error',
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
  const theme = document.documentElement.dataset.theme
  if (theme !== 'dark' && theme !== 'light')
    return { skipped: 'theme unavailable' }

  const styleId = `wezdeck-theme-debug-${theme}`
  document.getElementById(styleId)?.remove()
  if (declarations) {
    const style = document.createElement('style')
    style.id = styleId
    style.textContent = `html[data-theme='${theme}'] [data-deck] { ${declarations} }`
    document.head.append(style)
  }

  const deck = document.querySelector('[data-deck]')
  const computed = deck && getComputedStyle(deck)
  return {
    ok: true,
    theme,
    colors: Object.fromEntries(
      Object.keys(colors as object).map((name) => [
        name,
        computed?.getPropertyValue(name).trim(),
      ]),
    ),
  }
}

export function applyThemeMaterial(material: unknown) {
  if (material !== 'glass' && material !== 'default')
    return { skipped: 'unknown theme material' }
  if (document.visibilityState !== 'visible') return { skipped: 'page hidden' }

  const root = document.documentElement
  if (material === 'glass') delete root.dataset.themeMaterial
  else root.dataset.themeMaterial = material

  return {
    ok: true,
    material,
    reducedTransparency: matchMedia('(prefers-reduced-transparency: reduce)')
      .matches,
    blurSupported: CSS.supports('backdrop-filter', 'blur(1px)'),
  }
}
