import { cn } from '@/lib/utils'

// One headline system for the whole page: left edge, one size, no label above.
// `split` puts the supporting line beside the headline on wide screens.
export function SectionHeading({
  id,
  title,
  description,
  split = false,
  onDark = false,
}: {
  id: string
  title: React.ReactNode
  description?: string
  split?: boolean
  onDark?: boolean
}) {
  return (
    <div className={cn('flex flex-col gap-6', split && 'lg:grid lg:grid-cols-[1.35fr_1fr] lg:items-end lg:gap-16')}>
      <h2
        id={id}
        className="max-w-[18ch] text-balance text-[clamp(2.25rem,4.6vw,3.75rem)] font-semibold leading-[1.02] tracking-[-0.038em]"
      >
        {title}
      </h2>
      {description ? (
        <p className={cn('max-w-xl text-pretty text-lg leading-relaxed', onDark ? 'text-white/70' : 'text-muted-foreground')}>
          {description}
        </p>
      ) : null}
    </div>
  )
}

export function Accent({ children }: { children: React.ReactNode }) {
  return <span className="text-primary">{children}</span>
}
