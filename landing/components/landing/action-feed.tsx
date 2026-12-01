'use client'

import { useState } from 'react'
import { CheckCircle2, CloudRain, type LucideIcon, MapPinned, Receipt, Snowflake } from 'lucide-react'
import { SectionHeading } from './section-heading'
import { cn } from '@/lib/utils'

type Card = {
  id: string
  icon: LucideIcon
  name: string
  tone: 'info' | 'warning' | 'primary' | 'slate'
  signal: string
  title: string
  detail: string
  action: string
  done: string
}

const CARDS: Card[] = [
  {
    id: 'rain',
    icon: CloudRain,
    name: 'Rain Day Mover',
    tone: 'info',
    signal: '80% rain Thursday',
    title: '3 exterior jobs are in the rain',
    detail: 'Friday is clear. Moves Mike, Priya and Dan to the same times and drafts the reschedule texts.',
    action: 'Move to Friday & text',
    done: '3 jobs moved · 3 texts sent',
  },
  {
    id: 'lead',
    icon: Snowflake,
    name: 'Cold Lead Nudge',
    tone: 'slate',
    signal: 'Unopened 4 days',
    title: 'Quote #1009 to Bruno A. went quiet',
    detail: '"Hi Bruno, just checking you got the quote for the eavestroughs. Happy to answer any questions!"',
    action: 'Send friendly follow-up',
    done: 'Follow-up sent by text',
  },
  {
    id: 'invoice',
    icon: Receipt,
    name: 'Overdue Invoice Chase',
    tone: 'warning',
    signal: '$3,107.50 overdue',
    title: '2 invoices are past due',
    detail: 'Sends a polite reminder with your Interac e-Transfer email and a one-tap copy link.',
    action: 'Send 2 e-Transfer reminders',
    done: '2 reminders sent',
  },
  {
    id: 'gap',
    icon: MapPinned,
    name: 'Route Gap Filler',
    tone: 'primary',
    signal: 'Open 1–4pm Wednesday',
    title: '4 regulars nearby are due for service',
    detail: '"We\u2019re in your neighbourhood Wednesday afternoon. Want us to do your windows while we\u2019re there?"',
    action: 'Text 4 nearby clients',
    done: '4 offers sent',
  },
]

const TONES = {
  info: 'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  primary: 'bg-primary-soft text-primary-strong',
  slate: 'bg-secondary text-muted-foreground',
}

export function ActionFeed() {
  const [done, setDone] = useState<Record<string, boolean>>({})
  const remaining = CARDS.filter((c) => !done[c.id]).length

  return (
    <section id="features" aria-labelledby="feed-title" className="border-y border-border bg-subtle py-24 md:py-32">
      <div className="mx-auto grid max-w-7xl gap-14 px-5 md:px-8 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
        <div className="flex flex-col gap-8 lg:sticky lg:top-28 lg:self-start">
          <SectionHeading
            id="feed-title"
            eyebrow="Home screen action feed"
            title="Your home screen does the chasing."
            description="CrewDocket watches the forecast, your quotes, your invoices and your route. When something needs you, it shows up as a card with the work already done. One tap and it's handled."
          />
          <div className="rounded-2xl border border-border bg-background">
            <p className="border-b border-border px-5 py-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              What it watches for you
            </p>
            <ul className="divide-y divide-border">
              {[
                [CloudRain, 'The forecast', 'Rain or snow on a booked outdoor day'],
                [Snowflake, 'Your quotes', 'Sent but not opened or answered'],
                [Receipt, 'Your invoices', 'Past due, with the reminder written'],
                [MapPinned, 'Your route', 'Open gaps near clients who are due'],
              ].map(([Icon, label, detail]) => {
                const I = Icon as LucideIcon
                return (
                  <li key={label as string} className="flex items-start gap-3 px-5 py-3.5">
                    <I className="mt-0.5 size-4 shrink-0 text-primary-strong" aria-hidden />
                    <p className="text-sm leading-relaxed">
                      <span className="font-medium">{label as string}</span>
                      <span className="text-muted-foreground">{' \u2014 '}{detail as string}</span>
                    </p>
                  </li>
                )
              })}
            </ul>
          </div>
          <p className="hidden text-sm text-muted-foreground lg:block">Try it: tap any card to see it handled.</p>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between px-1">
            <p className="text-sm font-semibold">Needs you today</p>
            <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
              {remaining === 0 ? 'All clear' : `${remaining} of ${CARDS.length} left`}
            </p>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {CARDS.map((c) => {
              const isDone = !!done[c.id]
              return (
                <li
                  key={c.id}
                  className={cn(
                    'shadow-soft flex flex-col rounded-2xl border bg-background p-5 transition-all',
                    isDone ? 'border-primary/30' : 'border-border',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className={cn('flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', TONES[c.tone])}>
                      <c.icon className="size-3.5" aria-hidden />
                      {c.name}
                    </span>
                    <span className="text-xs text-muted-foreground">{c.signal}</span>
                  </div>
                  <h3 className="mt-4 text-lg font-semibold tracking-tight">{c.title}</h3>
                  <p className="mt-1.5 flex-1 text-pretty text-sm leading-relaxed text-muted-foreground">{c.detail}</p>
                  {isDone ? (
                    <p className="mt-5 flex h-11 items-center justify-center gap-2 rounded-xl bg-primary-soft text-sm font-medium text-primary-strong">
                      <CheckCircle2 className="size-4" aria-hidden />
                      {c.done}
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setDone((d) => ({ ...d, [c.id]: true }))}
                      className="mt-5 flex h-11 items-center justify-center rounded-xl bg-primary-strong text-sm font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.2)] transition-colors hover:bg-primary-strong/90"
                    >
                      {c.action}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </section>
  )
}
