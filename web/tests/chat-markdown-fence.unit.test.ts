import { createElement } from 'react'
import type React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Streamdown } from 'streamdown'
import { describe, expect, it } from 'vitest'

import { asBlockCode } from '#/features/chat-markdown'

// Fence without a language: Streamdown hands `code` no className, exactly
// like inline code, so the inline chip (px-1, background) indented the first
// line of the block. asBlockCode tags the fence's code before it renders.
function codeClasses(
  markdown: string,
  pre: boolean,
): Array<string | undefined> {
  const seen: Array<string | undefined> = []
  renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode: 'static',
        components: {
          code: ({ className }: { className?: string }) => {
            seen.push(className)
            return null
          },
          ...(pre
            ? {
                pre: ({ children }: { children?: React.ReactNode }) =>
                  createElement('pre', null, asBlockCode(children)),
              }
            : {}),
        },
      } as never,
      markdown,
    ),
  )
  return seen
}

const sample = '```\nfirst\n```\n\n```ts\nx\n```\n\n`inline`'

describe('chat fenced code without a language', () => {
  it('reaches code with no className, like inline code', () => {
    expect(codeClasses(sample, false)).toEqual([
      undefined,
      'language-ts',
      undefined,
    ])
  })

  it('is tagged as block code; language and inline code are unchanged', () => {
    expect(codeClasses(sample, true)).toEqual([
      'block',
      'language-ts',
      undefined,
    ])
  })
})
