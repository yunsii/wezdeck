// Optimistic & host-backed outbox bubbles at the end of the thread: messages
// sent from the web console that the transcript does not show yet (queued),
// those it never showed once the agent went idle (lost — 未确认), and host
// paste errors (failed). Each unsettled bubble can be resent, loaded back into
// the composer for editing, or dismissed.
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'

import { SentAttachments, withAttachmentNote } from './chat-attachments'
import { PendingTimingControl } from './pending-timing-control'
import type { DeliveryPolicy } from './session-delivery-options'

export type Pending = {
  text: string
  /** ms when sent; also the key */
  at: number
  browserSentAt?: number
  /** Browser time when the host acknowledged this local write. */
  acceptedAt?: number
  note?: string
  /** uploaded names sent with it: the bubble shows them as the message will */
  attachments?: Array<string>
  /** local object URLs shown inside the optimistic bubble while uploading */
  localPreviews?: Array<string>
  /** progress label while local image attachments are uploading */
  uploading?: string
  /** absolute transcript index where the transcript ended when it was sent */
  after?: number
  /** host outbox record id when backed by host sent-messages.json */
  sentId?: string
  /** host deferred queue record id */
  deferredId?: string
  deferredPolicy?: 'after_turn' | 'after_review'
  deferredStatus?:
    'queued' | 'waiting_review' | 'releasing' | 'failed' | 'stale'
  deferredArmedAt?: number
  /** client_op UUID used to deduplicate local optimistic bubbles against host outbox */
  clientOp?: string
  /** host paste error when state === 'failed' */
  error?: string
  /**
   * sending: the host has not taken it yet; queued: in the pane, not yet in
   * the transcript; lost: derived by settle() or host outbox — the agent went
   * idle and the transcript never showed it (未确认); failed: host paste error
   */
  state?:
    'sending' | 'queued' | 'deferred' | 'waiting_review' | 'lost' | 'failed'
}

export function pendingKey(
  item: Pick<Pending, 'clientOp' | 'sentId' | 'at'>,
): string | number {
  // Prefer clientOp over sentId so a locally-sent optimistic bubble keeps the
  // exact same React key once the host outbox assigns a sentId (~500 ms later),
  // avoiding a remount that replays `chat-in` from opacity 0.
  return item.clientOp ?? item.sentId ?? item.at
}

export function PendingBubbles({
  pending,
  onResend,
  onEdit,
  onTicket,
  onDismiss,
  onTimingChange,
}: {
  pending: Array<Pending>
  onResend?: (item: Pending) => void
  onEdit?: (item: Pending) => void
  onTicket?: (item: Pending) => void
  onDismiss?: (item: Pending) => void
  onTimingChange?: (item: Pending, policy: DeliveryPolicy) => void
}) {
  const { t } = useLingui()
  const [confirmKey, setConfirmKey] = useState<string | number | null>(null)
  // queued before the conversation opened: shown still, like its messages
  const atMount = useRef(new Set(pending.map(pendingKey)))
  useLostTrace(pending)
  if (pending.length === 0) return null
  return (
    <div aria-label={t`Queued messages`} className="grid gap-2">
      {pending.map((item) => {
        const review = item.state === 'waiting_review'
        const deferred = item.state === 'deferred'
        const releasing = item.deferredStatus === 'releasing'
        const lost = item.state === 'lost'
        const failed = item.state === 'failed'
        const errorText = item.error
        const key = pendingKey(item)
        return (
          <div key={key} className="grid min-w-0 gap-1">
            {/* the user bubble itself — same box, same text and image strip
                as the message it becomes (Bubble), faded like Claude Code's
                queued input; it turns solid once the agent takes the message */}
            <div
              data-pending={item.state ?? 'queued'}
              className={cn(
                'min-w-0 rounded-card message-user bg-(--message-user-bg) px-3.5 py-2.5 text-body leading-relaxed break-words whitespace-pre-wrap text-(color:--message-user-text)',
                lost || failed ? 'opacity-80' : 'opacity-55',
                !atMount.current.has(key) && 'chat-pending-in',
              )}
            >
              <SentAttachments
                text={withAttachmentNote(item.text, item.attachments)}
              />
              {item.localPreviews?.length && !item.attachments?.length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {item.localPreviews.map((url, idx) => (
                    <img
                      key={`${idx}-${url}`}
                      src={url}
                      alt=""
                      className="size-16 rounded-control object-cover opacity-90"
                    />
                  ))}
                </div>
              ) : null}
              {item.uploading ? (
                <p className="mt-1 text-meta opacity-80">{item.uploading}</p>
              ) : item.note && !item.attachments?.length ? (
                <span className="opacity-70">
                  {item.text ? ' ' : ''}({item.note})
                </span>
              ) : null}
            </div>
            {lost || failed || review || deferred ? (
              <div
                role="status"
                className={cn(
                  'flex flex-wrap items-center justify-end gap-x-3 text-meta',
                  failed ? 'text-status-error' : 'text-status-waiting',
                )}
              >
                <span className="min-w-0 break-words">
                  {releasing
                    ? t`Sending…`
                    : deferred
                      ? errorText
                        ? t`Waiting to retry`
                        : item.deferredArmedAt
                          ? t`Waiting for this turn to finish`
                          : t`Waiting for the next turn to finish`
                      : review
                        ? t`Turn finished: review before sending`
                        : failed
                          ? errorText
                            ? t`Send failed: ${errorText}`
                            : t`Send failed`
                          : t`Not confirmed in the conversation; it may still be in the agent input`}
                </span>
                {onTimingChange &&
                item.deferredId &&
                item.deferredPolicy &&
                !releasing &&
                !failed ? (
                  <PendingTimingControl
                    policy={item.deferredPolicy}
                    onChange={(policy) => onTimingChange(item, policy)}
                  />
                ) : null}
                {onResend &&
                !releasing &&
                item.deferredStatus !== 'stale' &&
                (review || deferred || lost || failed) ? (
                  <Button
                    variant="link"
                    size="none"
                    onClick={() => {
                      if (lost && confirmKey !== key) {
                        setConfirmKey(key)
                        return
                      }
                      setConfirmKey(null)
                      onResend(item)
                    }}
                  >
                    {review || deferred
                      ? t`Send now`
                      : lost && confirmKey === key
                        ? t`Send again`
                        : t`Resend`}
                  </Button>
                ) : null}
                {lost && confirmKey === key ? (
                  <span
                    className="flex flex-wrap items-center gap-2"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setConfirmKey(null)
                    }}
                  >
                    <span>{t`Check the terminal input first; resending may duplicate this message.`}</span>
                    <Button
                      variant="link"
                      size="none"
                      autoFocus
                      onClick={() => setConfirmKey(null)}
                    >
                      {t`Cancel`}
                    </Button>
                  </span>
                ) : null}
                {onEdit && !releasing ? (
                  <Button
                    variant="link"
                    size="none"
                    className="text-brand-text"
                    onClick={() => onEdit(item)}
                  >
                    {t`Edit`}
                  </Button>
                ) : null}
                {onTicket && !releasing ? (
                  <Button
                    variant="link"
                    size="none"
                    className="text-status-running"
                    onClick={() => onTicket(item)}
                  >
                    {t`To ticket`}
                  </Button>
                ) : null}
                {onDismiss && !releasing ? (
                  <Button
                    variant="link"
                    size="none"
                    className="text-brand-muted"
                    onClick={() => onDismiss(item)}
                  >
                    {t`Remove`}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

/**
 * One client trace per bubble that turns lost (`wezdeck-host diag` pulls the
 * ring): age and length only, never the text. Also the false-alarm meter —
 * a message the agent did take but whose transcript line does not match
 * what was typed shows up here too.
 */
function useLostTrace(pending: Array<Pending>) {
  const seen = useRef(new Set<string | number>())
  const lost = pending.filter((item) => item.state === 'lost')
  const key = lost.map(pendingKey).join(',')
  useEffect(() => {
    for (const item of lost) {
      const k = pendingKey(item)
      if (seen.current.has(k)) continue
      seen.current.add(k)
      trace('send-lost', {
        age_ms: Date.now() - item.at,
        chars: item.text.length,
        attachments: item.attachments?.length ?? 0,
      })
    }
    // keyed by the set of lost bubbles, not the array identity
  }, [key])
}
