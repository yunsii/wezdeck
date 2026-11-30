import { createContext, useContext, useState } from 'react'
import type { Dispatch, ReactNode, SetStateAction } from 'react'

import type { ResourceAlert } from '#/lib/resource-alerts'

export type ResourceAlertPreview = {
  alerts: ResourceAlert[]
  offline: boolean
  signature: string
}

type PreviewContext = {
  preview: ResourceAlertPreview | null
  setPreview: Dispatch<SetStateAction<ResourceAlertPreview | null>>
}

const context = createContext<PreviewContext | null>(null)

export function ResourceAlertPreviewProvider({
  children,
}: {
  children: ReactNode
}) {
  const [preview, setPreview] = useState<ResourceAlertPreview | null>(null)
  return (
    <context.Provider value={{ preview, setPreview }}>
      {children}
    </context.Provider>
  )
}

export function useResourceAlertPreview() {
  const value = useContext(context)
  if (!value) throw new Error('ResourceAlertPreviewProvider is missing')
  return value
}
