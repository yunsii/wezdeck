// 全局会话搜索 (docs/session-search.md): its relay reads and writes, kept
// apart so capabilities.ts stays under its line budget.
import type { Capability } from './capabilities'

const c = (name: string, zh: string, en: string): Capability => ({
  name,
  what: { zh, en },
})

export const sessionSearchReads: Array<Capability> = [
  c(
    'session.search',
    '跨所有仍存在的工作树搜索会话标题、任务轨迹与提问摘要',
    'Find conversations across existing worktrees by title, task timeline and prompt excerpt',
  ),
  c(
    'session.search.detail',
    '预览目标历史会话的完整任务轨迹',
    'Preview the full task timeline of a historical conversation',
  ),
  c(
    'session.search.ask.job',
    '「让 agent 找」搜索任务的进度与结果（每条带匹配理由）',
    'Progress and results of an agent search, each with why it matches',
  ),
  c(
    'session.open.job',
    '全局历史会话恢复任务的启动、完成或失败状态',
    'Progress and outcome of a global conversation recovery',
  ),
]

export const sessionSearchWrites: Array<Capability> = [
  c(
    'session.search.ask',
    '让 agent 按你的描述在会话目录里找会话：读每个会话的任务轨迹与仓库别名，只读、单次调用',
    'Ask an agent to find conversations from your description: it reads each task timeline and repository aliases, read-only, one call',
  ),
  c(
    'session.open',
    '按索引键重验原工作树与 Agent profile，再在托管窗格恢复历史会话',
    'Recheck the original worktree and agent profile before resuming a historical conversation',
  ),
]
