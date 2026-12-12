import { cn } from '@/lib/utils'

export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn('w-fit text-sm font-medium tracking-[-0.005em] text-[oklch(0.46_0.115_163)]', className)}>{children}</p>
  )
}

export function SectionHeading({
  id,
  eyebrow,
  title,
  description,
  align = 'left',
}: {
  id: string
  eyebrow: string
  title: React.ReactNode
  description?: string
  align?: 'left' | 'center'
}) {
  return (
    <div className={cn('flex max-w-3xl flex-col gap-5', align === 'center' && 'mx-auto items-center text-center')}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 id={id} className="text-balance text-4xl font-semibold leading-[1.05] tracking-[-0.035em] md:text-5xl">
        {title}
      </h2>
      {description ? (
        <p className="max-w-2xl text-pretty text-lg leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </div>
  )
}

export function Accent({ children }: { children: React.ReactNode }) {
  return <span className="text-primary">{children}</span>
}
