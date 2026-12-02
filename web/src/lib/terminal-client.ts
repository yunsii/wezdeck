import { z } from '#/lib/zod'

import { localEntryFor, probeRuntime } from './runtime-client'

const terminalClientSchema = z.object({
  selected: z.string(),
  options: z.array(
    z.object({ id: z.string(), name: z.string(), available: z.boolean() }),
  ),
})
export type TerminalClientState = z.infer<typeof terminalClientSchema>

async function requestTerminalClient(
  id?: string,
): Promise<TerminalClientState> {
  const connection =
    (await localEntryFor('terminal.select', false)) ?? (await probeRuntime())
  if (!connection) throw new Error('WezDeck Runtime is not reachable')
  const response = await fetch(
    new Request(`${connection.baseUrl}/api/v1/terminal-client`, {
      targetAddressSpace: 'loopback',
      ...(id
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          }
        : {}),
      signal: AbortSignal.timeout(8000),
    } as RequestInit & { targetAddressSpace: 'loopback' }),
  )
  const body: unknown = await response.json()
  if (!response.ok) {
    const error =
      body && typeof body === 'object' && 'error' in body
        ? String(body.error)
        : `HTTP ${response.status}`
    throw new Error(error)
  }
  return terminalClientSchema.parse(body)
}

export const getTerminalClient = () => requestTerminalClient()
export const selectTerminalClient = (id: string) => requestTerminalClient(id)
