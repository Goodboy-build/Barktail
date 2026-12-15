import { Input as InputPrimitive } from '@base-ui/react/input'

import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

interface InputProps extends Omit<ComponentProps<typeof InputPrimitive>, 'className'> {
  className?: string
}

export function Input({ className, ...props }: InputProps) {
  return (
    <InputPrimitive
      data-slot='input'
      className={cn(
        'h-8 w-full min-w-0 appearance-none rounded-md border border-input bg-background px-2.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
