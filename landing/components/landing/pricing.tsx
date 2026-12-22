import { ArrowRight, Check } from 'lucide-react'
import { SectionHeading } from './section-heading'
import { APP_URL } from '@/lib/site'

const INCLUDED = [
  'Unlimited crew members',
  'AI assistant that prepares bookings and drafts for review',
  'Lead inbox and website quote form',
  'Quotes, scheduling, crew pay and invoices',
  'Provincial HST, GST and PST',
  'Interac e-Transfer and card payments',
  '1-click CSV import from Jobber or QuickBooks',
  'Works on your phone and desktop browser',
  'A confirm on every money action, and Undo',
  'Quotes and invoices in your colours, on your own link address',
]

export function Pricing() {
  return (
    <section id="pricing" aria-labelledby="pricing-title" className="py-24 md:py-32">
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-5 md:px-8 lg:grid-cols-[1fr_1.1fr] lg:gap-20">
        <div className="flex flex-col gap-8">
          <SectionHeading
            id="pricing-title"
            title="One price for the whole business."
            description="Your whole crew is included. Start a 30-day trial with a card, then pay one flat monthly subscription."
          />
          <ul className="flex flex-col gap-3">
            {['Cancel anytime, export your data anytime', 'Prices in Canadian dollars', 'Add your whole crew at no extra cost'].map((t) => (
              <li key={t} className="flex items-center gap-2.5 text-muted-foreground">
                <Check className="size-4 text-primary" aria-hidden />
                {t}
              </li>
            ))}
          </ul>
        </div>

        <div className="overflow-hidden rounded-3xl border border-border bg-background">
          <div className="bg-primary-soft p-7 md:p-10">
            <p className="text-lg font-semibold tracking-[-0.02em]">Free for 30 days</p>
            <p className="mt-6 flex items-baseline gap-2">
              <span className="text-7xl font-semibold tracking-[-0.05em] tabular-nums">$0</span>
              <span className="text-muted-foreground">today</span>
            </p>
            <p className="mt-2 text-lg text-muted-foreground">
              Then <span className="font-semibold text-foreground">$49 CAD / month</span> for the whole business.
            </p>
            <a
              href={APP_URL}
              className="group mt-7 flex h-12 items-center justify-center gap-2 rounded-xl bg-primary-strong text-[15px] font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_1px_2px_rgb(4_120_87/0.3)] transition-colors hover:bg-primary-strong/90"
            >
              Start your 30 days free
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </a>
          </div>
          <ul className="grid gap-x-6 gap-y-4 p-7 sm:grid-cols-2 md:p-10">
            {INCLUDED.map((f) => (
              <li key={f} className="flex items-start gap-2.5 text-[15px] leading-snug">
                <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                {f}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
