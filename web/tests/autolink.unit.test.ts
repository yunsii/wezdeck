import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ChatMarkdown } from '#/features/chat-markdown'
import { cjkPlugin, shortUrl } from '#/lib/autolink'
import { Streamdown } from 'streamdown'

const PR = 'https://cnb.cool/awesomeaicode/infra/coco-forge/-/pulls/1821'

function render(markdown: string) {
  const links: Array<string | undefined> = []
  const html = renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode: 'static',
        plugins: { cjk: cjkPlugin },
        components: {
          a: ({ href }: { href?: string }) => {
            links.push(href)
            return 'LINK'
          },
          strong: ({ children }: { children?: React.ReactNode }) =>
            createElement('b', null, children),
        },
      } as never,
      markdown,
    ),
  )
  return { links, html }
}

describe('where a bare URL ends', () => {
  it.each([
    [`合并 PR #1821（${PR}）吗？`, '合并 PR #1821（LINK）吗？'],
    [`看 ${PR}。`, '看 LINK。'],
    [`看 ${PR}，再说`, '看 LINK，再说'],
    [`「${PR}」`, '「LINK」'],
    [`(${PR}) ok`, '(LINK) ok'],
    [`**${PR}**`, '<b>LINK</b>'],
    [`**${PR}**，好`, '<b>LINK</b>，好'],
    [`先 **看 ${PR}**，好`, '先 <b>看 LINK</b>，好'],
    [`**${PR}（说明）**，好`, '<b>LINK（说明）</b>，好'],
    [`- **${PR}**，好`, '<b>LINK</b>，好'],
  ])('%s', (markdown, shown) => {
    const { links, html } = render(markdown)
    expect(links).toEqual([PR])
    expect(html).toContain(shown)
  })

  it('pairs each bold link on its own', () => {
    const { links, html } = render(`**${PR}**，**${PR}**。`)
    expect(links).toEqual([PR, PR])
    expect(html).toContain('<b>LINK</b>，<b>LINK</b>。')
  })
})

describe('shortUrl', () => {
  it.each([
    [PR, 'coco-forge #1821'],
    ['https://cnb.cool/a/b/-/issues/7/', 'b #7'],
    ['https://github.com/stablyai/orca/pull/12', 'orca #12'],
    ['https://wezdeck.yuns.love/', 'wezdeck.yuns.love'],
    ['http://127.0.0.1:3018/zh/console', '127.0.0.1:3018/zh/console'],
    [
      'https://github.com/stablyai/orca/pull/12#discussion_r123456789',
      'github.com/…/12#…',
    ],
    [
      'https://example.com/docs/guides/getting-started?tab=readme',
      'example.com/…/getting-started?…',
    ],
    // the real host, not the user info in front of it
    ['https://cnb.cool@evil.example/a/-/pulls/1', 'evil.example/a/-/pulls/1'],
    ['https://example.com/%E0%A4%A', 'example.com/%E0%A4%A'],
    ['PR #1821', null],
    ['mailto:a@b.c', null],
  ])('%s', (url, label) => expect(shortUrl(url)).toBe(label))
})

describe('ChatMarkdown links', () => {
  const html = (text: string, streaming = false) =>
    renderToStaticMarkup(
      createElement(ChatMarkdown, { text, streaming, variant: 'document' }),
    )

  it('labels a bare URL and keeps the full address in the page', () => {
    const out = html(`（${PR}）吗？`)
    expect(out).toContain('data-label="coco-forge #1821"')
    expect(out).toContain(`href="${PR}"`)
    expect(out).toContain(`>${PR}</span>`)
  })

  it('leaves a titled link as written', () => {
    const out = html(`[看这个](${PR})`)
    expect(out).toContain('>看这个</a>')
    expect(out).not.toContain('data-label')
  })

  it('does not relabel a link titled with another address', () => {
    const out = html(`[https://a.example/x](${PR})`)
    expect(out).toContain('>https://a.example/x</a>')
    expect(out).not.toContain('data-label')
  })
})
