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
