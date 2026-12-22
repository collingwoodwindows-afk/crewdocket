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
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-5 md:px-8 lg:grid-cols-2">
        <div className="flex flex-col gap-8">
          <SectionHeading
            id="pricing-title"
            eyebrow="Pricing"
            title="One price for the whole business."
            description="Your whole crew is included. Start a 30-day trial with a card, then pay one flat monthly subscription."
          />
          <ul className="flex flex-col gap-3 text-sm">
            {['Cancel anytime, export your data anytime', 'Prices in Canadian dollars', 'Add your whole crew at no extra cost'].map((t) => (
              <li key={t} className="flex items-center gap-2.5 text-muted-foreground">
                <Check className="size-4 text-primary" aria-hidden />
                {t}
              </li>
            ))}
          </ul>
        </div>

        <div className="shadow-soft rounded-3xl border border-border bg-background p-2">
          <div className="rounded-[1.25rem] bg-primary-soft p-7">
            <div className="flex items-center justify-between">
              <p className="font-semibold">Free trial</p>
              <span className="rounded-full bg-background px-2.5 py-1 text-xs font-medium text-primary-strong ring-1 ring-primary/20">
                30 days free
              </span>
            </div>
            <p className="mt-6 flex items-baseline gap-2">
              <span className="text-6xl font-semibold tracking-tight tabular-nums">$0</span>
              <span className="text-muted-foreground">today</span>
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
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
          <ul className="grid gap-x-6 gap-y-3 p-7 sm:grid-cols-2">
            {INCLUDED.map((f) => (
              <li key={f} className="flex items-start gap-2.5 text-sm">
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
