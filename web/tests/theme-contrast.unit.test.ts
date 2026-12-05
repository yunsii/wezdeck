// covers: web/src/styles/deck.css web/src/styles/tokens.css
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  join(import.meta.dirname, '..', 'src', 'styles', 'deck.css'),
  'utf8',
)
const tokenCss = readFileSync(
  join(import.meta.dirname, '..', 'src', 'styles', 'tokens.css'),
  'utf8',
)
type Rgb = readonly [number, number, number]

function declarations(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const blocks = css.matchAll(
    new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'g'),
  )
  return Object.fromEntries(
    [...blocks].flatMap((block) =>
      [...block[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [
        match[1],
        match[2].trim(),
      ]),
    ),
  )
}

const base = declarations('[data-deck]')
const themes = {
  light: { ...base, ...declarations("html[data-theme='light'] [data-deck]") },
  dark: { ...base, ...declarations("html[data-theme='dark'] [data-deck]") },
}

function hex(theme: Record<string, string | undefined>, name: string): Rgb {
  let value = theme[name]
  while (value?.startsWith('var(')) {
    const referenced = value.match(/var\((--[\w-]+)\)/)?.[1]
    if (!referenced) break
    value = theme[referenced]
  }
  const match = value?.match(/^#([\da-f]{6})$/i)
  if (!match) throw new Error(`${name} is not a hex color: ${value}`)
  return [1, 3, 5].map((offset) =>
    parseInt(match[1].slice(offset - 1, offset + 1), 16),
  ) as unknown as Rgb
}

function mix(foreground: Rgb, background: Rgb, alpha: number): Rgb {
  return foreground.map((channel, index) =>
    Math.round(channel * alpha + background[index] * (1 - alpha)),
  ) as unknown as Rgb
}

function luminance(color: Rgb) {
  const channels = color.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function contrast(first: Rgb, second: Rgb) {
  const [high, low] = [luminance(first), luminance(second)].sort(
    (a, b) => b - a,
  )
  return (high + 0.05) / (low + 0.05)
}

const statuses = ['running', 'waiting', 'done', 'error'] as const

describe('theme token ownership', () => {
  it('keeps console color values in the deck scope', () => {
    const root = tokenCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(root).not.toMatch(/--brand-[\w-]+:/)
    expect(tokenCss).not.toMatch(/html\[data-theme=/)
  })
  it('keeps theme-dependent values in tokens, so a box can scope a theme', () => {
    // theme-scope.tsx: a per-theme rule other than a token block would
    // follow the page's theme inside a box of the other one
    expect(css).not.toMatch(
      /html\[data-theme='(?:light|dark)'\] (?!\[data-deck\] \{)/,
    )
  })
})

describe('theme contrast', () => {
  for (const [name, theme] of Object.entries(themes)) {
    const surface = hex(theme, '--brand-surface')
    const selected = mix(
      hex(theme, '--list-row-accent'),
      surface,
      name === 'dark' ? 0.24 : 0.15,
    )

    it(`keeps secondary text readable on ${name} surfaces`, () => {
      for (const token of ['--brand-muted', '--brand-label']) {
        for (const [backgroundName, background] of Object.entries({
          deck: hex(theme, '--brand-deck'),
          surface,
          selected,
        })) {
          expect(
            contrast(hex(theme, token), background),
            `${token} on ${backgroundName}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
    })

    it(`keeps text readable on the ${name} solid selected row`, () => {
      // docs/web-ux.md §3: the open row is --row-selected, its text the
      // on-row-selected pair
      const fill = hex(theme, '--row-selected')
      for (const token of ['--on-row-selected', '--on-row-selected-muted']) {
        expect(
          contrast(hex(theme, token), fill),
          `${token} on --row-selected`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    })

    it(`keeps count badges and the primary button readable in ${name}`, () => {
      // count-badge.tsx --count-*; button.tsx solid / submit
      for (const kind of ['action', 'running', 'done', 'error']) {
        expect(
          contrast(
            hex(theme, `--count-${kind}-text`),
            hex(theme, `--count-${kind}-bg`),
          ),
          `--count-${kind}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
      expect(
        contrast(
          hex(theme, '--submit-button-text'),
          hex(theme, '--submit-button-bg'),
        ),
        '--submit-button',
      ).toBeGreaterThanOrEqual(4.5)
      // an unchecked checkbox's outline: non-text contrast on page and card
      for (const ground of ['--brand-deck', '--brand-surface']) {
        expect(
          contrast(hex(theme, '--control-edge'), hex(theme, ground)),
          `--control-edge on ${ground}`,
        ).toBeGreaterThanOrEqual(3)
      }
      // a meter's track shows on page and card; its words read on it
      for (const ground of ['--brand-deck', '--brand-surface']) {
        expect(
          contrast(hex(theme, '--meter-track'), hex(theme, ground)),
          `--meter-track on ${ground}`,
        ).toBeGreaterThanOrEqual(1.3)
      }
      expect(
        contrast(hex(theme, '--brand-text'), hex(theme, '--meter-track')),
        '--brand-text on --meter-track',
      ).toBeGreaterThanOrEqual(4.5)
      // disabled: --brand-label on the neutral track
      expect(
        contrast(hex(theme, '--brand-label'), hex(theme, '--segment-track')),
        'disabled button',
      ).toBeGreaterThanOrEqual(4.5)
    })

    for (const status of statuses) {
      it(`keeps ${status} ink readable on ${name} surfaces`, () => {
        const ink = hex(theme, `--status-${status}-ink`)
        expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(ink, selected)).toBeGreaterThanOrEqual(4.5)
      })

      it(`keeps ${status} badge foreground readable in ${name}`, () => {
        expect(
          contrast(
            hex(theme, `--on-${status}`),
            hex(theme, `--brand-${status}`),
          ),
        ).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})
