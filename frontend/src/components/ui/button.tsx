import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { twMerge } from 'tailwind-merge'

const button = cva('inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-semibold transition-colors disabled:opacity-60', {
  variants: { variant: {
    primary: 'primary px-5 py-3',
    outline: 'outlined px-4 py-2 text-sm',
    icon: 'icon size-10',
  } },
  defaultVariants: { variant: 'primary' },
})

export function Button({ variant, className, ...props }: ComponentProps<'button'> & VariantProps<typeof button>) {
  return <button type="button" className={twMerge(button({ variant }), className)} {...props} />
}
