'use client'

import { useEffect, useState } from 'react'
import { ArrowRight, Camera, Check } from 'lucide-react'
import { PhoneSimulator, type Run } from './phone-simulator'
import { APP_URL, TRADES } from '@/lib/site'

export function Hero() {
  const [run, setRun] = useState<Run | null>(null)
  const start = (r: Omit<Run, 'id'>) => setRun({ ...r, id: Date.now() })

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = window.setTimeout(() => {
      setRun((current) => current ?? { scenario: 'screenshot', id: Date.now() })
    }, 1400)
    return () => window.clearTimeout(t)
  }, [])

  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden pt-28 md:pt-32">
      <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-5 pb-20 md:px-8 grid-cols-1 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10 lg:pb-24 [&>*]:min-w-0">
        <div className="flex flex-col items-start gap-7">
          <h1
            id="hero-title"
            className="text-balance text-[clamp(3rem,7vw,6.25rem)] font-semibold leading-[0.94] tracking-[-0.047em]"
          >
            Customer texts in.
            <span className="block text-primary">Paid jobs out.</span>
          </h1>

          <p className="max-w-xl text-pretty text-lg leading-relaxed text-muted-foreground">
            Paste a customer screenshot or dictate a request. CrewDocket prices the job from your price book, adds the right tax and
            puts it on your schedule. You check it and tap confirm.
          </p>

          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
            <a
              href={APP_URL}
              className="group flex h-12 items-center justify-center gap-2 rounded-xl bg-primary-strong px-6 text-[15px] font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_1px_2px_rgb(4_120_87/0.3)] transition-colors hover:bg-primary-strong/90"
            >
              Start your 30 days free
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </a>
            <button
              type="button"
              onClick={() => {
                start({ scenario: 'screenshot' })
                document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
              className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-background px-5 text-[15px] font-medium shadow-[0_1px_2px_rgb(15_23_42/0.05)] transition-colors hover:bg-subtle"
            >
              <Camera className="size-4 text-primary" aria-hidden />
              Try pasting a text screenshot
            </button>
          </div>

          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {['30-day trial with a card', 'Unlimited crew', 'HST, GST & PST built in'].map((t) => (
              <li key={t} className="flex items-center gap-1.5">
                <Check className="size-4 text-primary" aria-hidden />
                {t}
              </li>
            ))}
          </ul>
        </div>

        <div id="demo" className="relative flex flex-col items-center">
          <p className="mb-4 flex items-center justify-center gap-2 text-xs font-medium text-muted-foreground">
            <span aria-hidden className="size-1.5 rounded-full bg-primary" />
            Tap a prompt to try it
          </p>
          <PhoneSimulator run={run} onRun={start} />
        </div>
      </div>

      <div className="relative border-t border-border py-6">
        <div className="mx-auto flex max-w-7xl items-center gap-6 px-5 md:px-8">
          <p className="hidden shrink-0 text-xs font-medium text-muted-foreground md:block">Built for</p>
          <div className="relative flex-1 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
            <ul className="flex w-max animate-marquee gap-10">
              {[...TRADES, ...TRADES].map((t, i) => (
                <li key={`${t}-${i}`} aria-hidden={i >= TRADES.length} className="whitespace-nowrap text-[15px] font-medium text-foreground/70">
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  )
}
