'use client'

import Image from 'next/image'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Calendar, Check, DollarSign, Filter, HardHat, House, MessageSquare, Users } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SectionHeading, Accent } from '@/components/landing/section-heading'

type Screen = {
  key: string
  label: string
  icon: typeof House
  title: string
  body: string
  points: string[]
  desk: string
  phone?: string
  url: string
}

const SCREENS: Screen[] = [
  {
    key: 'today',
    label: 'Today',
    icon: House,
    title: 'Open it in the truck. Know the day in one look.',
    body: 'Your route, the next stop with the gate code, and the three things to do before you leave. Navigate, call or text in one tap.',
    points: ['Route with live progress', 'Next stop with notes and crew', 'Before-you-leave checklist'],
    desk: '/app/desk-today.png',
    phone: '/app/phone-today.png',
    url: 'app.crewdocket.com/today',
  },
  {
    key: 'schedule',
    label: 'Schedule',
    icon: Calendar,
    title: 'A week your crew can actually read.',
    body: 'Drag a job to move it. Rain coming Thursday? Move every outdoor job and text each client in one go.',
    points: ['Week and day views', 'One-tap rain-day moves', 'Crew colour on every job'],
    desk: '/app/desk-schedule.png',
    phone: '/app/phone-schedule.png',
    url: 'app.crewdocket.com/schedule',
  },
  {
    key: 'money',
    label: 'Money',
    icon: DollarSign,
    title: 'Who owes you, and how fast you get paid.',
    body: 'Every open invoice by due date, eight weeks of collections, and a chase queue that drafts the polite reminder for you.',
    points: ['Interac e-Transfer built in', 'HST, GST and PST done right', 'Overdue chase in one tap'],
    desk: '/app/desk-money.png',
    phone: '/app/phone-money.png',
    url: 'app.crewdocket.com/money',
  },
  {
    key: 'crew',
    label: 'Crew',
    icon: HardHat,
    title: 'Payday without the spreadsheet.',
    body: 'What each person earned, the cash they are holding, and what you owe them, worked out from the jobs they finished.',
    points: ['Percentage or hourly pay', 'Cash-in-hand offsets', 'Settle and copy the summary'],
    desk: '/app/desk-crew.png',
    phone: '/app/phone-crew.png',
    url: 'app.crewdocket.com/crew',
  },
  {
    key: 'clients',
    label: 'Clients',
    icon: Users,
    title: 'It tells you who to call today.',
    body: 'CrewDocket learns each client’s usual gap between cleans and flags the ones coming due, with call, text and book right there.',
    points: ['Due-again rhythm per client', 'Lifetime value and owed', 'One-tap rebook'],
    desk: '/app/desk-clients.png',
    url: 'app.crewdocket.com/clients',
  },
  {
    key: 'comms',
    label: 'Comms',
    icon: MessageSquare,
    title: 'Every text and email, already sorted.',
    body: 'It reads the inbox for you: unhappy clients, damage reports and referrals rise to the top with a drafted reply.',
    points: ['Texts and email in one inbox', 'Drafted replies to approve', 'Client history beside the thread'],
    desk: '/app/desk-comms.png',
    url: 'app.crewdocket.com/comms',
  },
  {
    key: 'sales',
    label: 'Quotes',
    icon: Filter,
    title: 'Leads to won work, with nudges built in.',
    body: 'New, talking, quoted, won. Anyone who goes quiet gets flagged before the job goes cold.',
    points: ['Pipeline you can scan', 'Cold-lead nudges', 'Quotes accepted from a phone'],
    desk: '/app/desk-sales.png',
    url: 'app.crewdocket.com/quotes',
  },
]

const ADVANCE_MS = 6500

export function ProductTour() {
  const [active, setActive] = useState(0)
  const [auto, setAuto] = useState(true)
  const [paused, setPaused] = useState(false)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setAuto(false)
  }, [])

  useEffect(() => {
    if (!auto || paused) return
    const id = window.setTimeout(() => setActive((i) => (i + 1) % SCREENS.length), ADVANCE_MS)
    return () => window.clearTimeout(id)
  }, [active, auto, paused])

  useEffect(() => {
    const tab = tabRefs.current[active]
    const list = tab?.parentElement
    if (!tab || !list || list.scrollWidth <= list.clientWidth) return
    list.scrollTo({ left: tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth' })
  }, [active])

  const choose = useCallback((i: number, focus = false) => {
    setAuto(false)
    setActive(i)
    if (focus) tabRefs.current[i]?.focus()
  }, [])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') choose((active + 1) % SCREENS.length, true)
    else if (e.key === 'ArrowLeft') choose((active - 1 + SCREENS.length) % SCREENS.length, true)
    else if (e.key === 'Home') choose(0, true)
    else if (e.key === 'End') choose(SCREENS.length - 1, true)
    else return
    e.preventDefault()
  }

  const s = SCREENS[active]

  return (
    <section aria-labelledby="tour-title" className="border-y border-border bg-subtle py-24 md:py-32">
      <div className="mx-auto flex max-w-7xl flex-col gap-12 px-5 md:px-8">
        <SectionHeading
          id="tour-title"
          eyebrow="The real app"
          align="center"
          title={
            <>
              Not a mockup. <Accent>This is CrewDocket.</Accent>
            </>
          }
          description="Every screen below is the actual app, running a sample window-cleaning business. Same on the laptop at home and the phone in your pocket."
        />

        <div
          role="tablist"
          aria-label="App screens"
          onKeyDown={onKey}
          className="relative mx-auto flex max-w-full gap-1 overflow-x-auto rounded-2xl border border-border bg-background p-1.5 shadow-[0_1px_2px_rgb(15_23_42/0.04)] [scrollbar-width:none]"
        >
          {SCREENS.map((x, i) => {
            const on = i === active
            const Icon = x.icon
            return (
              <button
                key={x.key}
                ref={(el) => {
                  tabRefs.current[i] = el
                }}
                role="tab"
                id={`tour-tab-${x.key}`}
                aria-selected={on}
                aria-controls="tour-panel"
                tabIndex={on ? 0 : -1}
                onClick={() => choose(i)}
                className={cn(
                  'relative flex shrink-0 items-center gap-2 overflow-hidden rounded-xl px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                  on ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-subtle hover:text-foreground',
                )}
              >
                <Icon className="size-4" aria-hidden />
                {x.label}
                {on && auto && !paused ? (
                  <span
                    aria-hidden
                    key={`bar-${active}`}
                    className="absolute inset-x-3 bottom-1 h-0.5 origin-left rounded-full bg-background/40 [animation:tourbar_linear_forwards]"
                    style={{ animationDuration: `${ADVANCE_MS}ms` }}
                  />
                ) : null}
              </button>
            )
          })}
        </div>

        <div
          id="tour-panel"
          role="tabpanel"
          aria-labelledby={`tour-tab-${s.key}`}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
          className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)] lg:gap-14"
        >
          <div key={`copy-${s.key}`} className="flex flex-col gap-5 animate-rise lg:order-none order-last">
            <h3 className="text-balance text-2xl font-semibold leading-tight tracking-[-0.025em] md:text-3xl">{s.title}</h3>
            <p className="text-pretty text-base leading-relaxed text-muted-foreground md:text-lg">{s.body}</p>
            <ul className="flex flex-col gap-3">
              {s.points.map((p) => (
                <li key={p} className="flex items-center gap-3 text-sm font-medium md:text-base">
                  <span className="flex size-6 items-center justify-center rounded-full bg-primary-soft text-primary">
                    <Check className="size-3.5" aria-hidden />
                  </span>
                  {p}
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">
              {active + 1} of {SCREENS.length}
              <span className="sr-only">: {s.label}</span>
            </p>
          </div>

          <div className="relative pb-10 lg:pb-0 lg:pr-16">
            <figure className="overflow-hidden rounded-2xl border border-border bg-background shadow-[0_30px_80px_-30px_rgb(15_23_42/0.35)]">
              <div className="flex items-center gap-3 border-b border-border bg-subtle px-4 py-2.5">
                <div className="flex gap-1.5" aria-hidden>
                  <span className="size-2.5 rounded-full bg-border" />
                  <span className="size-2.5 rounded-full bg-border" />
                  <span className="size-2.5 rounded-full bg-border" />
                </div>
                <div className="mx-auto truncate rounded-md bg-background px-3 py-1 font-mono text-xs text-muted-foreground">
                  {s.url}
                </div>
                <div className="w-10" aria-hidden />
              </div>
              <div className="relative aspect-[1440/900] bg-subtle">
                {SCREENS.map((x, i) => (
                  <Image
                    key={x.key}
                    src={x.desk || '/placeholder.svg'}
                    alt={`CrewDocket ${x.label} screen on desktop`}
                    fill
                    sizes="(min-width: 1024px) 860px, 100vw"
                    priority={i === 0}
                    className={cn(
                      'object-cover object-top transition-opacity duration-500',
                      i === active ? 'opacity-100' : 'opacity-0',
                    )}
                    aria-hidden={i !== active}
                  />
                ))}
              </div>
            </figure>

            <div
              className={cn(
                'absolute -bottom-2 right-2 w-[28%] max-w-[210px] transition-all duration-500 md:right-4 lg:-bottom-10 lg:right-0',
                s.phone ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-4 opacity-0',
              )}
              aria-hidden={!s.phone}
            >
              <div className="rounded-[2rem] border-[6px] border-foreground bg-foreground shadow-[0_24px_60px_-20px_rgb(15_23_42/0.5)]">
                <div className="relative aspect-[390/844] overflow-hidden rounded-[1.55rem] bg-background">
                  {SCREENS.filter((x) => x.phone).map((x) => (
                    <Image
                      key={x.key}
                      src={x.phone! || '/placeholder.svg'}
                      alt={`CrewDocket ${x.label} screen on a phone`}
                      fill
                      sizes="210px"
                      className={cn(
                        'object-cover object-top transition-opacity duration-500',
                        x.key === s.key ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
