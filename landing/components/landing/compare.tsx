import { Check } from 'lucide-react'

const SWITCH_STEPS = [
  { title: 'Export your clients', body: 'Download the client CSV from Jobber or QuickBooks. It takes a couple of clicks.' },
  { title: 'Drop it in', body: 'Names, addresses and phone numbers come across in one import. Nothing to retype.' },
  { title: 'Invite your crew by text', body: 'They get a link, see their stops, and you never pay per seat.' },
]
import { Logo } from './logo'
import { SectionHeading } from './section-heading'

const ROWS: { label: string; us: string; them: string; themOk?: boolean }[] = [
  { label: 'Price', us: '$49 CAD / month for the whole business', them: 'Varies by plan and team size' },
  { label: 'AI for field work', us: 'Review booking details from customer screenshots', them: 'Voice and chat for supported tasks' },
  { label: 'Canadian HST, GST & PST', us: 'Built in for every province and territory', them: 'Set up tax rates yourself', themOk: true },
  { label: 'Interac e-Transfer invoices', us: 'Native, with one-tap copy for customers. Cards too, when you want them', them: 'Card payments first; e-Transfer tracked manually' },
  { label: 'Crew members', us: 'Unlimited, no per-user fees', them: 'Per-user limits by plan' },
]

export function Compare() {
  return (
    <section id="compare" aria-labelledby="compare-title" className="bg-subtle py-24 md:py-32">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <SectionHeading
          id="compare-title"
          split
          title="How it compares to Jobber."
          description="See how the two products handle daily crew work, Canadian taxes and payments."
        />

        <div className="mt-14 md:overflow-hidden md:rounded-3xl md:border md:border-border md:bg-background">
          <table className="block w-full text-left md:table">
            <caption className="sr-only">CrewDocket compared with Jobber</caption>
            <thead className="sr-only md:not-sr-only md:table-header-group">
              <tr className="border-b border-border">
                <th scope="col" className="w-[26%] px-8 py-6">
                  <span className="sr-only">Feature</span>
                </th>
                <th scope="col" className="w-[40%] bg-primary-soft px-8 py-6">
                  <Logo />
                </th>
                <th scope="col" className="px-8 py-6 text-base font-semibold text-muted-foreground">
                  Jobber
                </th>
              </tr>
            </thead>
            <tbody className="flex flex-col gap-3 md:table-row-group">
              {ROWS.map((r) => (
                <tr
                  key={r.label}
                  className="block overflow-hidden rounded-2xl border border-border bg-background md:table-row md:rounded-none md:border-0 md:border-b md:last:border-0"
                >
                  <th scope="row" className="block px-5 pb-3 pt-4 align-top text-[15px] font-semibold md:table-cell md:px-8 md:py-6 md:font-medium">
                    {r.label}
                  </th>
                  <td className="block bg-primary-soft px-5 py-3.5 align-top md:table-cell md:px-8 md:py-6">
                    <span aria-hidden className="mb-1 block text-sm font-medium text-primary-strong md:hidden">CrewDocket</span>
                    <span className="flex items-start gap-2.5 font-medium">
                      <Check className="mt-1 size-4 shrink-0 text-primary-strong" aria-hidden />
                      {r.us}
                    </span>
                  </td>
                  <td className="block px-5 py-3.5 align-top text-muted-foreground md:table-cell md:px-8 md:py-6">
                    <span aria-hidden className="mb-1 block text-sm font-medium md:hidden">Jobber</span>
                    {r.them}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-5 max-w-3xl text-sm text-muted-foreground">
          Jobber details from its publicly listed team plans. Check jobber.com for current pricing. Jobber is a trademark
          of its owner.
        </p>

        <div className="mt-20">
          <h3 className="text-3xl font-semibold tracking-[-0.035em] md:text-4xl">Switch in an afternoon.</h3>
          <p className="mt-3 text-lg text-muted-foreground">Keep your old account until you&apos;re happy.</p>
          <ol className="mt-10 grid gap-10 md:grid-cols-3 md:gap-8">
            {SWITCH_STEPS.map(({ title, body }, i) => (
              <li key={title} className="border-t border-border pt-6">
                <p className="text-xl font-semibold tracking-[-0.02em]">
                  <span className="mr-2.5 tabular-nums text-muted-foreground/70">{i + 1}</span>
                  {title}
                </p>
                <p className="mt-2 text-pretty leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
