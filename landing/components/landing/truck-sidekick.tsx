import { ArrowDown, CheckCircle2, Code2, Inbox, ImageIcon, Mail, Sparkles } from 'lucide-react'
import { SectionHeading } from './section-heading'

const THREAD: { from: 'me' | 'cd'; text: string; image?: boolean }[] = [
  { from: 'me', text: 'today' },
  { from: 'cd', text: '3 stops: 9a Mike Chen, 12 Elm St · 11:30a Priya Patel, 88 Ross Ave · 2p Dan Okafor, 4 Pine Ct. $640 booked.' },
  { from: 'me', text: 'Screenshot from Sarah K.', image: true },
  { from: 'cd', text: 'Booked Sarah Kowalski Thu 1pm, windows + gutters, $322.05 incl. HST. crewdocket.com/j/8F2K' },
  { from: 'me', text: 'done Chen' },
  { from: 'cd', text: 'Done. Invoice #1041 for $203.40 texted to Mike with e-Transfer to pay@riversidewc.ca' },
  { from: 'me', text: 'spent $84.75 gas' },
  { from: 'cd', text: 'Logged $84.75 fuel, Truck 1. HST $9.75 claimable. Fuel this week: $212.40' },
]

const COMMANDS = [
  ['today / tomorrow', 'Stops, addresses and times'],
  ['done [client]', 'Marks it complete and sends the invoice'],
  ['spent $[amount] [item]', 'Logs the expense and splits out the tax'],
  ['Send a screenshot', 'Creates the client, quote and booking'],
]

export function TruckSidekick() {
  return (
    <section aria-labelledby="sidekick-title" className="py-24 md:py-32">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <SectionHeading
          id="sidekick-title"
          eyebrow="Truck Sidekick + Inbound leads"
          title="Text it from the truck. Leads file themselves."
          description="Every workspace gets its own business number and its own lead email address. Both feed the same AI that runs your Command screen."
        />

        <div className="mt-14 grid gap-5 lg:grid-cols-2">
          <article className="flex flex-col overflow-hidden rounded-3xl border border-border bg-subtle">
            <div className="flex items-center justify-between border-b border-border bg-background px-6 py-4">
              <div>
                <h3 className="font-semibold tracking-tight">Truck Sidekick</h3>
                <p className="text-sm text-muted-foreground">Text your CrewDocket number. Replies fit in one SMS.</p>
              </div>
              <span className="rounded-lg border border-border px-2.5 py-1 font-mono text-xs tabular-nums">(705) 555-0144</span>
            </div>
            <ol className="flex flex-1 flex-col gap-2 p-6" aria-label="Example text conversation">
              {THREAD.map((m, i) =>
                m.from === 'me' ? (
                  <li key={i} className="ml-auto max-w-[75%]">
                    {m.image ? (
                      <span className="flex items-center gap-2 rounded-2xl rounded-br-md bg-slate-900 px-3.5 py-2 text-sm text-white">
                        <ImageIcon className="size-4" aria-hidden />
                        {m.text}
                      </span>
                    ) : (
                      <span className="block rounded-2xl rounded-br-md bg-slate-900 px-3.5 py-2 font-mono text-sm text-white">
                        {m.text}
                      </span>
                    )}
                  </li>
                ) : (
                  <li
                    key={i}
                    className="mr-auto max-w-[85%] rounded-2xl rounded-bl-md border border-border bg-background px-3.5 py-2 text-sm leading-snug shadow-[0_1px_2px_rgb(15_23_42/0.04)]"
                  >
                    {m.text}
                  </li>
                ),
              )}
            </ol>
            <dl className="grid border-t border-border bg-background sm:grid-cols-2">
              {COMMANDS.map(([cmd, what]) => (
                <div key={cmd} className="border-b border-border px-6 py-3.5 sm:odd:border-r">
                  <dt className="font-mono text-[13px] font-medium text-primary-strong">{cmd}</dt>
                  <dd className="text-sm text-muted-foreground">{what}</dd>
                </div>
              ))}
            </dl>
          </article>

          <article className="flex flex-col overflow-hidden rounded-3xl border border-border bg-subtle">
            <div className="border-b border-border bg-background px-6 py-4">
              <h3 className="font-semibold tracking-tight">Inbound lead inbox</h3>
              <p className="text-sm text-muted-foreground">No form builder. No Formspree. Leads arrive already priced.</p>
            </div>
            <div className="flex flex-1 flex-col gap-3 p-6">
              <div className="rounded-2xl border border-border bg-background p-4">
                <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <Mail className="size-3.5" aria-hidden />
                  Your lead address
                </p>
                <p className="mt-1.5 font-mono text-[15px] font-medium">riverside@leads.crewdocket.com</p>
                <p className="mt-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <Code2 className="size-3.5" aria-hidden />
                  Or paste one line on your website
                </p>
                <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-900 px-3 py-2.5 font-mono text-[12px] text-slate-100">
                  {'<script src="https://crewdocket.com/f/riverside.js" async></script>'}
                </pre>
              </div>

              <div className="rounded-2xl border border-border bg-background p-4">
                <p className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="flex items-center gap-2 font-medium">
                    <Inbox className="size-3.5" aria-hidden />
                    From: tom.reyes@gmail.com
                  </span>
                  <span>7:48 AM</span>
                </p>
                <p className="mt-2 text-sm leading-relaxed">
                  {'"Hi, looking for a price on cleaning the gutters on a 2-storey at 5 Harbour Rd. Sometime next week?"'}
                </p>
              </div>

              <div className="flex justify-center text-muted-foreground" aria-hidden>
                <span className="flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs">
                  <Sparkles className="size-3 text-primary" />
                  Parsed and priced
                  <ArrowDown className="size-3" />
                </span>
              </div>

              <div className="shadow-soft rounded-2xl border border-primary/30 bg-background p-4">
                <div className="flex items-center justify-between">
                  <p className="font-semibold">New lead · Tom Reyes</p>
                  <span className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-strong">Quote drafted</span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {[
                    ['Service', 'Gutter clean, 2-storey'],
                    ['Address', '5 Harbour Rd'],
                    ['Timing', 'Next week'],
                    ['Quote', '$215 + HST = $242.95'],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-xs text-muted-foreground">{k}</dt>
                      <dd className="font-medium tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4">
                  <p className="text-xs text-muted-foreground">Emailed to Tom with an Accept link once you tap send</p>
                  <span className="shrink-0 rounded-lg bg-primary-strong px-3 py-1.5 text-xs font-semibold text-primary-foreground">
                    Send quote
                  </span>
                </div>
              </div>
              <p className="mt-auto flex items-center gap-2 px-1 text-xs text-muted-foreground">
                <CheckCircle2 className="size-3.5 text-primary-strong" aria-hidden />
                When Tom accepts, the job lands on your schedule and he gets a confirmation text.
              </p>
            </div>
          </article>
        </div>
      </div>
    </section>
  )
}
