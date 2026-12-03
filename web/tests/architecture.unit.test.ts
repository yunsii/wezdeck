import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  capabilityGroups,
  decisions,
} from '#/features/architecture/capabilities'
import { CONCEPTS, COPY } from '#/features/architecture/copy'
import { flows } from '#/features/architecture/flows'
import { overview } from '#/features/architecture/overview'
import { securityDiagram, threats } from '#/features/architecture/security'
import { layout, problems } from '#/features/architecture/layout'

// The architecture page (features/architecture) lists every entry point of
// the local services. These read the lists out of the source and compare, so
// a new endpoint, action or RPC fails here until the page describes it.
const repo = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')

const RUNTIME = 'native/wezdeck-runtime/windows/src/Runtime'
const WSL = 'native/wezdeck-host'

const names = (id: string) =>
  new Set(
    capabilityGroups
      .find((group) => group.id === id)
      ?.items.map((item) => item.name),
  )

/** the quoted strings in `case "a", "b":` lines inside one Go function */
function goCases(source: string, func: RegExp) {
  const start = source.search(func)
  expect(start, `function ${func} not found`).toBeGreaterThanOrEqual(0)
  const body = source.slice(start, source.indexOf('\n}\n', start))
  const out = new Set<string>()
  for (const line of body.matchAll(/^\s*case\s+("[^:]+):/gm))
    for (const quoted of line[1].matchAll(/"([^"]+)"/g)) out.add(quoted[1])
  return out
}

const sorted = (set: Set<string>) => [...set].sort()

/** collab.Flags' commands (internal/collab/collab.go) */
function collabCommands() {
  const source = repo(`${WSL}/internal/collab/collab.go`)
  const start = source.indexOf('var Flags =')
  const block = source.slice(start, source.indexOf('\n}', start))
  return [...block.matchAll(/^\s*"([a-z]+)":/gm)].map((m) => m[1])
}

describe('architecture page: diagrams', () => {
  it.each([overview, ...flows, securityDiagram].map((d) => [d.id, d]))(
    '%s is well formed',
    (_, diagram) => {
      expect(problems(diagram)).toEqual([])
      // two cards never share a lane cell
      const cells = layout(diagram).placed.map((p) => `${p.x}:${p.y}`)
      expect(new Set(cells).size).toBe(cells.length)
    },
  )
})

describe('architecture page: capabilities match the source', () => {
  it('local entry HTTP endpoints', () => {
    const source = repo(`${WSL}/internal/localhttp/server.go`)
    const routes = new Set(
      [...source.matchAll(/path == "(\/[a-z0-9/-]+)"/g)].map((m) => m[1]),
    )
    const desktop = repo(`${WSL}/internal/localhttp/desktop.go`)
    const reads = desktop.slice(desktop.indexOf('var desktopReads'))
    for (const m of reads
      .slice(0, reads.indexOf('\n}'))
      .matchAll(/"(\/api\/v1\/[a-z/]+)":/g))
      routes.add(m[1])
    const page = names('local-http')
    // prefixes are separate handlers (collab / remote / actions), listed with a placeholder
    const listed = new Set([...page].filter((name) => !name.includes('<')))
    expect(sorted(listed)).toEqual(sorted(routes))
    for (const prefix of ['collab', 'remote', 'actions'])
      expect(
        [...page].some((name) => name.startsWith(`/api/v1/${prefix}/`)),
        prefix,
      ).toBe(true)
  })

  it('the Runtime serves the local entry only what it forwards', () => {
    const source = repo(`${RUNTIME}/RuntimeWebServer.cs`)
    const routes = [...source.matchAll(/^\s*"(\/api\/v1\/[a-z/]+)" =>/gm)].map(
      (m) => m[1],
    )
    const desktop = repo(`${WSL}/internal/localhttp/desktop.go`)
    const reads = desktop.slice(
      desktop.indexOf('var desktopReads'),
      desktop.indexOf('var desktopActions'),
    )
    const forwarded = [...reads.matchAll(/"(\/api\/v1\/[a-z/]+)":/g)].map(
      (m) => m[1],
    )
    expect(sorted(new Set(routes))).toEqual(
      sorted(new Set(['/api/v1/health', ...forwarded])),
    )
    const block = source.slice(
      source.indexOf('["capabilities"]'),
      source.indexOf('["observed_at"]', source.indexOf('["capabilities"]')),
    )
    const caps = [...block.matchAll(/"([a-z_.]+)"/g)]
      .map((m) => m[1])
      .filter((c) => c !== 'capabilities')
    const actions = desktop.slice(desktop.indexOf('var desktopActions'))
    const goCaps = [
      ...reads.matchAll(/: +"([a-z_.]+)"/g),
      ...actions.slice(0, actions.indexOf('\n}')).matchAll(/: +"([a-z_.]+)"/g),
    ].map((m) => m[1])
    expect(sorted(new Set(caps))).toEqual(sorted(new Set(goCaps)))
  })

  it('Runtime host actions', () => {
    const source = repo(`${RUNTIME}/RequestRouter.cs`)
    const actions = new Set(
      [...source.matchAll(/\("([a-z_]+)", "([a-z_]+)"\) =>/g)].map(
        (m) => `${m[1]}/${m[2]}`,
      ),
    )
    expect(sorted(names('runtime-actions'))).toEqual(sorted(actions))
  })

  it('local entry collab and remote allowlists', () => {
    const server = repo(`${WSL}/internal/localhttp/server.go`)
    const block = (name: string) => {
      const start = server.indexOf(`var ${name} =`)
      expect(start, name).toBeGreaterThanOrEqual(0)
      return server.slice(start, server.indexOf('\n)\n', start))
    }
    const keysStart = server.indexOf('var collabQueryKeys =')
    const keys = server.slice(keysStart, server.indexOf('\n}', keysStart))
    const parseKeys = (source: string) =>
      Object.fromEntries(
        [...source.matchAll(/"([a-z]+)":\s*\{([^}]*)\}/g)].map((match) => [
          match[1],
          [...match[2].matchAll(/"([a-z]+)"/g)].map((item) => item[1]),
        ]),
      )
    const commands = Object.keys(parseKeys(keys))
    expect(commands.length).toBeGreaterThan(5)
    const described = capabilityGroups
      .find((g) => g.id === 'local-http')
      ?.items.find((i) => i.name.startsWith('/api/v1/collab/'))
    for (const command of commands)
      expect(described?.what.en, command).toContain(command)
    const wslCollab = repo(`${WSL}/internal/collab/collab.go`)
    const wslKeys = wslCollab.slice(
      wslCollab.indexOf('var Flags ='),
      wslCollab.indexOf('\n}', wslCollab.indexOf('var Flags =')),
    )
    expect(parseKeys(keys)).toEqual(parseKeys(wslKeys))

    const set = (name: string) =>
      new Set([...block(name).matchAll(/"([a-z._]+)"/g)].map((m) => m[1]))
    // plus the bridge's local-only actions (remote.devices,
    // remote.device.approve / revoke): neither relay reads nor writes
    const localOnly = [...names('bridge')]
      .filter((n) => /^remote\.[a-z.]+$/.test(n))
      .map((n) => n.slice('remote.'.length))
    const reads = set('remoteReads')
    const writes = set('remoteWrites')
    for (const action of names('relay-reads'))
      expect(reads.has(action), action).toBe(true)
    for (const action of names('relay-writes'))
      expect(writes.has(action), action).toBe(true)
    expect(sorted(new Set([...reads, ...writes]))).toEqual(
      sorted(
        new Set([
          ...names('relay-reads'),
          ...names('relay-writes'),
          ...localOnly,
        ]),
      ),
    )
  })

  it('relay reads, writes and the rest', () => {
    const relay = repo(`${WSL}/relay.go`)
    expect(sorted(goCases(relay, /^func readRPC\(/m))).toEqual(
      sorted(names('relay-reads')),
    )
    const dispatch = goCases(relay, /^func dispatchRPC\(/m)
    const start = relay.search(/^func dispatchRPC\(/m)
    const body = relay.slice(start, relay.indexOf('\n}\n', start))
    // actions answered by `if f.Action == "x" {` (guards with && are not routes)
    for (const m of body.matchAll(/if f\.Action == "([a-z.]+)" \{/g))
      dispatch.add(m[1])
    const writes = names('relay-writes')
    const other = [...names('relay-other')]
    expect(
      sorted(new Set([...dispatch].filter((a) => !writes.has(a)))),
    ).toEqual(sorted(new Set(other.filter((n) => !n.includes('<')))))
    // the final fallback hands every other action to the ticket reads
    const fallback = /\n\treturn collab\.Run\(f\.Action, f\.Args\)\n\}$/.test(
      body + '\n}',
    )
    const described = capabilityGroups
      .find((g) => g.id === 'relay-other')
      ?.items.find((i) => i.name.includes('<'))
    expect(Boolean(described), 'collab fallback described').toBe(fallback)
    if (described)
      for (const command of collabCommands())
        expect(described.what.en, command).toContain(command)
    expect(sorted(new Set([...dispatch].filter((a) => writes.has(a))))).toEqual(
      sorted(writes),
    )
    // runWrite's default branch is reply
    const run = goCases(
      repo(`${WSL}/remote_write.go`),
      /^func runWriteAction\(/m,
    )
    run.add('reply')
    expect(sorted(run)).toEqual(sorted(writes))
  })

  it('bridge allowlist', () => {
    const serve = goCases(
      repo(`${WSL}/serve.go`),
      /^func dispatch\(req request\)/m,
    )
    const page = names('bridge')
    const reads = names('relay-reads')
    const writes = names('relay-writes')
    for (const action of serve) {
      if (action.startsWith('collab.'))
        expect(page.has('collab.*'), action).toBe(true)
      else if (action.startsWith('remote.')) {
        const rest = action.slice('remote.'.length)
        expect(
          reads.has(rest) || writes.has(rest) || page.has(action),
          action,
        ).toBe(true)
      } else expect(page.has(action), action).toBe(true)
    }
    // and back: every concrete entry on the page is a dispatch case
    for (const name of page)
      if (!name.includes('*') && !name.includes('<'))
        expect(serve.has(name), name).toBe(true)
    const collab = capabilityGroups
      .find((g) => g.id === 'bridge')
      ?.items.find((i) => i.name === 'collab.*')
    for (const command of collabCommands()) {
      expect(serve.has(`collab.${command}`), command).toBe(true)
      expect(collab?.what.en, command).toContain(command)
    }
  })
})

describe('architecture page: file references', () => {
  // "relay_auth.go readAllowed" on the page: the file exists and names the
  // symbol. A rename or a moved function fails here instead of going stale.
  const text = JSON.stringify([
    overview,
    flows,
    securityDiagram,
    threats,
    capabilityGroups,
    decisions,
    COPY,
    CONCEPTS,
  ])
  const files = execFileSync('git', ['ls-files'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
  const refs = [
    ...new Set(
      [
        ...text.matchAll(
          /([\w/.-]+\.(?:go|cs|ts|tsx)) ([A-Za-z_][A-Za-z0-9_]*)/g,
        ),
      ]
        // identifiers only (verifyWrite, IsLoopbackHost), not prose like "dispatches"
        .filter((m) => /[A-Z_]/.test(m[2].slice(1)))
        .map((m) => `${m[1]} ${m[2]}`),
    ),
  ]

  it('finds references to check', () => {
    expect(refs.length).toBeGreaterThan(15)
  })

  it.each(refs.map((ref) => [ref]))('%s', (ref) => {
    const [file, symbol] = ref.split(' ')
    const matches = files.filter(
      (path) => path === file || path.endsWith(`/${file}`),
    )
    expect(matches, `${file} not in the repo`).not.toEqual([])
    const named = matches.some((path) =>
      new RegExp(`\\b${symbol}\\b`).test(repo(path)),
    )
    expect(named, `${symbol} not in ${matches.join(', ')}`).toBe(true)
  })
})
