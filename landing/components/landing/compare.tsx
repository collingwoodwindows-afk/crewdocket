import { Check, FileDown, Minus, Upload, UsersRound } from 'lucide-react'

const SWITCH_STEPS = [
  { icon: FileDown, title: 'Export your clients', body: 'Download the client CSV from Jobber or QuickBooks. It takes a couple of clicks.' },
  { icon: Upload, title: 'Drop it in', body: 'Names, addresses and phone numbers come across in one import. Nothing to retype.' },
  { icon: UsersRound, title: 'Invite your crew by text', body: 'They get a link, see their stops, and you never pay per seat.' },
]
import { Logo } from './logo'
import { SectionHeading } from './section-heading'

const ROWS: { label: string; us: string; them: string; themOk?: boolean }[] = [
  { label: 'Price', us: '$49 CAD / month, flat', them: '$199+ USD / month for teams' },
  { label: 'Screenshot to booking', us: 'Paste and confirm, about 10 seconds', them: 'Typed in by hand, field by field' },
  { label: 'Canadian HST, GST & PST', us: 'Built in for every province and territory', them: 'Set up tax rates yourself', themOk: true },
  { label: 'Interac e-Transfer invoices', us: 'Native, with one-tap copy for customers. Cards too, when you want them', them: 'Card payments first; e-Transfer tracked manually' },
  { label: 'Crew members', us: 'Unlimited, no per-user fees', them: 'Per-user limits by plan' },
  { label: 'Text commands from the truck', us: 'today, done, spent — by SMS', them: 'Open the app' },
]

export function Compare() {
  return (
    <section id="compare" aria-labelledby="compare-title" className="border-t border-border bg-subtle py-24 md:py-32">
      <div className="mx-auto max-w-5xl px-5 md:px-8">
        <SectionHeading
          id="compare-title"
          eyebrow="Compare"
          align="center"
          title="Why Canadian crews switch from Jobber."
          description="Same jobs, less typing, a quarter of the price, and built for how Canadians actually get paid."
        />

        <div className="shadow-soft mt-14 overflow-hidden rounded-3xl border border-border bg-background">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">CrewDocket compared with Jobber</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="w-[28%] px-5 py-5 font-medium text-muted-foreground md:px-7">
                  <span className="sr-only">Feature</span>
                </th>
                <th scope="col" className="bg-primary-soft/60 px-5 py-5 md:px-7">
                  <Logo />
                </th>
                <th scope="col" className="px-5 py-5 text-[15px] font-semibold text-muted-foreground md:px-7">
                  Jobber
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => (
                <tr key={r.label} className="border-b border-border last:border-0">
                  <th scope="row" className="px-5 py-4 align-top font-medium md:px-7">
                    {r.label}
                  </th>
                  <td className="bg-primary-soft/60 px-5 py-4 align-top md:px-7">
                    <span className="flex items-start gap-2 font-medium">
                      <Check className="mt-0.5 size-4 shrink-0 text-primary-strong" aria-hidden />
                      {r.us}
                    </span>
                  </td>
                  <td className="px-5 py-4 align-top text-muted-foreground md:px-7">
                    <span className="flex items-start gap-2">
                      <Minus className="mt-0.5 size-4 shrink-0" aria-hidden />
                      {r.them}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-5 text-center text-xs text-muted-foreground">
          Jobber details from its publicly listed team plans. Check jobber.com for current pricing. Jobber is a trademark
          of its owner.
        </p>

        <div className="mt-16 rounded-3xl border border-border bg-background p-6 md:p-8">
          <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <h3 className="text-2xl font-semibold tracking-tight">Switch in an afternoon.</h3>
            <p className="text-sm text-muted-foreground">Keep your old account until you&apos;re happy.</p>
          </div>
          <ol className="mt-6 grid gap-px overflow-hidden rounded-2xl border border-border bg-border md:grid-cols-3">
            {SWITCH_STEPS.map(({ icon: Icon, title, body }, i) => (
              <li key={title} className="flex flex-col gap-3 bg-background p-5">
                <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <span className="flex size-6 items-center justify-center rounded-full bg-primary-soft text-primary-strong">
                    <Icon className="size-3.5" aria-hidden />
                  </span>
                  Step {i + 1}
                </span>
                <p className="font-semibold">{title}</p>
                <p className="text-pretty text-sm leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
