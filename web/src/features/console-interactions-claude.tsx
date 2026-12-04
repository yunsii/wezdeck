// 交互调试 entries for Claude's AskUserQuestion beyond the basic ones in
// console-interactions-sections.tsx (kept apart for the file's line budget).
import type { AskStep } from './claude-ask-keys'
import type { Section } from './console-interactions-sections'
import { ASK_MULTI } from './console-interactions-samples'
import { AskCard } from './session-ask-claude'

export function claudeAskSections(
  keyFor: (name: string) => (key: string | Array<AskStep>) => Promise<void>,
): Array<Section> {
  return [
    {
      id: 'claude-ask-multi',
      group: 'prompt',
      tags: ['claude'],
      title: {
        zh: 'Claude 问答（多选，多题）',
        en: 'Claude questions (multi-select, several)',
      },
      source: {
        zh: 'AskUserQuestion 的 multiSelect 问题：TUI 画复选框，最后一行「Type something」可自己写',
        en: 'An AskUserQuestion multiSelect question: checkboxes, the last row “Type something” takes your own words',
      },
      keys: {
        zh: '序号切换勾选，Tab 进下一题；自己写：输入行序号、粘贴（自动勾上，此时 Enter 会取消勾选）、Tab、Enter；多题最后在提交页 Enter',
        en: 'A digit toggles, Tab moves on; your own answer: the digit of the input row, paste (ticks it; Enter there would untick it), Tab, Enter; several questions end with Enter on the review page',
      },
      demo: (
        <AskCard
          agent="claude"
          elicitation={ASK_MULTI}
          disabled={false}
          sendKey={keyFor('claude-ask-multi')}
        />
      ),
    },
  ]
}
