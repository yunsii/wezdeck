import { Button as BaseButton } from '@base-ui/react/button'
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '#/lib/utils'

// Every clickable in the app is this Button (eslint forbids a bare <button>
// outside components/): one focus ring and disabled state everywhere.
// default / outline / warning / ghost bring a shape (inline-flex, centred);
// solid / key / link are only a skin — the caller's classes lay it out, so a
// grid option card stays left-aligned and wraps. `plain` adds nothing.
const shape =
  'inline-flex items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap'

const buttonVariants = cva(
  'transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand-running disabled:pointer-events-none disabled:opacity-40',
  {
    variants: {
      variant: {
        /** a settings page's own action (保存 / 保存备注): the same primary
         * colour and disabled look as `solid` — it was the sky-blue status
         * fill with dark ink, faded to 40 % when disabled (2026-12-04) */
        default: `${shape} bg-(--submit-button-bg) font-semibold text-(color:--submit-button-text) hover:bg-(--submit-button-bg)/90 disabled:bg-(--segment-track) disabled:text-brand-label disabled:opacity-100`,
        /** the call to action: 保存 / 发送 / 创建 / 提交答案 — the theme's
         * one primary colour (--submit-button-*, the selected row's
         * family); it used to be ink (black on light, white on dark) beside
         * indigo 完成 / 新会话 in the same sheet (2026-12-04) */
        solid:
          'key-press rounded-card bg-(--submit-button-bg) font-semibold text-(color:--submit-button-text) disabled:bg-(--segment-track) disabled:text-brand-label disabled:opacity-100',
        entry:
          'key-press rounded-card bg-(--entry-button-bg) shadow-[inset_0_0_0_1px_var(--entry-button-edge)] font-semibold text-(color:--entry-button-text)',
        submit:
          'key-press rounded-card bg-(--submit-button-bg) font-semibold text-(color:--submit-button-text) disabled:bg-(--segment-track) disabled:text-brand-label disabled:opacity-100',
        /** a key on the deck surface: options, toolbar chips */
        key: 'key-press rounded-card border border-brand-edge bg-brand-deck text-brand-text',
        outline: `${shape} border border-brand-border bg-transparent text-brand-text hover:border-brand-running hover:text-status-running`,
        warning: `${shape} border border-brand-waiting bg-brand-waiting/10 text-status-waiting hover:bg-brand-waiting/20`,
        ghost: `${shape} text-brand-muted hover:bg-brand-soft hover:text-brand-text`,
        /** a quiet text action inside a row: 检查更新 */
        link: 'text-status-running',
        plain: '',
      },
      size: {
        default: 'min-h-10 px-4 text-body',
        sm: 'min-h-8 px-3 text-meta',
        /** phone touch target */
        lg: 'min-h-12 px-3 text-body',
        md: 'min-h-11 px-3 text-body',
        icon: 'size-8',
        /** round icon button in a header or sheet */
        round: 'size-10 rounded-full',
        none: '',
      },
    },
    compoundVariants: [
      { variant: 'link', size: 'default', className: 'min-h-0 px-0 text-body' },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export type ButtonProps = ComponentProps<typeof BaseButton> &
  VariantProps<typeof buttonVariants>

export function Button({
  className,
  variant,
  size,
  nativeButton,
  render,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      className={cn(
        buttonVariants({
          variant,
          size: size ?? (variant === 'plain' ? 'none' : undefined),
        }),
        className,
      )}
      nativeButton={nativeButton ?? render === undefined}
      render={render}
      {...props}
    />
  )
}

export { buttonVariants }
