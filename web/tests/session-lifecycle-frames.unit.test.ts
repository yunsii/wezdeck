import { expect, it } from 'vitest'

import { sessionLifecycleFindings } from './session-lifecycle-frames'

it('detects blank and stale conversation frames without flagging the job view', () => {
  const findings = sessionLifecycleFindings([
    {
      route: '/zh/console/sessions/new',
      header: '',
      selected: '',
      job: false,
      form: true,
    },
    {
      route: '/zh/console/sessions/job-1',
      header: '',
      selected: '',
      job: true,
      form: false,
    },
    {
      route: '/zh/console/sessions/next',
      header: '',
      selected: '',
      job: false,
      form: false,
    },
    {
      route: '/zh/console/sessions/next',
      header: 'old',
      selected: 'old',
      job: false,
      form: false,
    },
    {
      route: '/zh/console/sessions/next',
      header: 'next',
      selected: 'next',
      job: false,
      form: false,
    },
  ])
  expect(findings.map((item) => item.kind)).toEqual([
    'blank-detail',
    'wrong-detail',
    'wrong-selection',
  ])
})

it('requires the new conversation row to be selected on its first detail frame', () => {
  expect(
    sessionLifecycleFindings(
      [
        {
          route: '/zh/console/sessions/new-id',
          header: 'new-id',
          selected: '',
          job: false,
          form: false,
        },
      ],
      true,
    ).map((item) => item.kind),
  ).toEqual(['missing-selection'])
})

it('also requires a pending placeholder row while the real id is not open', () => {
  expect(
    sessionLifecycleFindings(
      [
        {
          route: '/zh/console/sessions/pending-1',
          header: 'pending-1',
          selected: '',
          job: false,
          form: false,
        },
      ],
      true,
    ),
  ).toEqual([
    {
      kind: 'missing-selection',
      frame: 0,
      route: '/zh/console/sessions/pending-1',
    },
  ])
})

it('flags the first message moving or blinking out on the handoff', () => {
  const text = '从手机开的新会话'
  const job = {
    route: '/zh/console/sessions/job-1',
    header: '',
    selected: '',
    job: true,
    form: false,
    prompt: 120,
    promptText: text,
  }
  const session = {
    route: '/zh/console/sessions/s1',
    header: 's1',
    selected: '',
    job: false,
    form: false,
  }
  const at = (prompt: number | null, promptText?: string) => ({
    ...session,
    prompt,
    promptText,
  })
  expect(sessionLifecycleFindings([job, at(122, text)])).toEqual([])
  expect(sessionLifecycleFindings([job, at(640, text)])).toEqual([
    { kind: 'prompt-moved', frame: 1, route: session.route },
  ])
  expect(sessionLifecycleFindings([job, at(null), at(120, text)])).toEqual([
    { kind: 'prompt-gone', frame: 1, route: session.route },
  ])
  // switched to another conversation: its own first message, or none
  expect(sessionLifecycleFindings([job, at(640, '另一个会话')])).toEqual([])
  expect(sessionLifecycleFindings([job, at(null)])).toEqual([])
})

it('flags job view remounts and view transitions across creation handoff', () => {
  const local = {
    route: '/zh/console/sessions/job-local-1',
    header: '',
    selected: '',
    job: true,
    jobMountId: 1,
    form: false,
  }
  const hostSameMount = {
    ...local,
    route: '/zh/console/sessions/job-real-1',
  }
  const hostRemounted = {
    ...hostSameMount,
    jobMountId: 2,
  }
  expect(sessionLifecycleFindings([local, hostSameMount])).toEqual([])
  expect(sessionLifecycleFindings([local, hostRemounted])).toEqual([
    { kind: 'job-remount', frame: 1, route: hostRemounted.route },
  ])
  expect(
    sessionLifecycleFindings([local, hostSameMount], false, [
      {
        from: '/zh/console/sessions/new',
        to: '/zh/console/sessions/job-local-1',
      },
      {
        from: '/zh/console/sessions/job-local-1',
        to: '/zh/console/sessions/job-real-1',
      },
      {
        from: '/zh/console/sessions/job-real-1',
        to: '/zh/console/sessions/s1',
      },
    ]).map((item) => item.kind),
  ).toEqual([
    'job-view-transition',
    'job-view-transition',
    'job-view-transition',
  ])
})
