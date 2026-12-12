import Image from 'next/image'
import { Camera, CheckCircle2, CloudRain, Copy, MessageSquareText, Mic, Wallet } from 'lucide-react'
import { SectionHeading } from './section-heading'

export function HowItWorks() {
  return (
    <section id="how" aria-labelledby="how-title" className="py-24 md:py-32">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <SectionHeading
          id="how-title"
          eyebrow="How it works"
          align="center"
          title={'From \u201ccan you come Thursday?\u201d to e-Transfer paid.'}
          description="Three steps. You never fill out a form, and nothing is booked or sent until you tap confirm."
        />

        <ol className="mt-16 grid gap-5 lg:grid-cols-3 lg:grid-rows-[1fr_auto]">
          <Step n="01" title="Snap it, text it, or tell it" body="Paste a screenshot, tap a one-tap prompt, or text a command from the truck. Zero data entry.">
            <div className="flex flex-col gap-2">
              {[
                { icon: Camera, label: 'Screenshot from Sarah K.', meta: 'Read in 2 sec' },
                { icon: Mic, label: '"Move Thursday to Friday"', meta: 'Voice' },
                { icon: MessageSquareText, label: 'done Chen', meta: 'Text to (705) 555-0144' },
              ].map(({ icon: Icon, label, meta }) => (
                <div key={label} className="flex items-center gap-3 rounded-xl border border-border bg-background px-3 py-2.5">
                  <Icon className="size-4 text-primary" aria-hidden />
                  <span className="flex-1 truncate text-sm font-medium">{label}</span>
                  <span className="text-xs text-muted-foreground">{meta}</span>
                </div>
              ))}
            </div>
          </Step>

          <Step n="02" title="Your crew runs the day" body="Stops, checklists, hourly or percentage pay tracking, and one-tap rain-day moves.">
            <div className="overflow-hidden rounded-xl border border-border bg-background">
              {[
                ['9:00', 'Mike Chen', 'Windows', true],
                ['11:30', 'Priya Patel', 'Gutters', true],
                ['2:00', 'Dan Okafor', 'Pressure wash', false],
              ].map(([time, name, svc, done]) => (
                <div key={name as string} className="flex items-center gap-3 border-b border-border px-3 py-2.5 last:border-0">
                  <span className="w-10 text-xs font-semibold tabular-nums">{time}</span>
                  <span className="flex-1 text-sm">
                    <span className="font-medium">{name}</span> <span className="text-muted-foreground">· {svc}</span>
                  </span>
                  {done ? (
                    <CheckCircle2 className="size-4 text-primary" aria-label="Done" />
                  ) : (
                    <span className="size-4 rounded-full border-2 border-border" role="img" aria-label="Not done" />
                  )}
                </div>
              ))}
              <div className="flex items-center justify-between bg-subtle px-3 py-2.5 text-xs">
                <span className="text-muted-foreground">Marcus · 30% share</span>
                <span className="font-semibold tabular-nums">$96.50 earned</span>
              </div>
            </div>
            <p className="mt-2 flex items-center gap-1.5 text-xs text-info">
              <CloudRain className="size-3.5" aria-hidden />
              Rain Thursday — 1 tap moves 3 jobs
            </p>
          </Step>

          <Step n="03" title="Done = invoiced and paid" body="Before and after photos, provincial tax, and a one-tap Interac e-Transfer copy button.">
            <div className="grid grid-cols-2 gap-2">
              <figure className="relative overflow-hidden rounded-xl border border-border">
                <Image src="/images/driveway-before.webp" alt="Driveway before pressure washing" width={300} height={220} className="aspect-[4/3] object-cover" />
                <figcaption className="absolute left-1.5 top-1.5 rounded-md bg-background/90 px-1.5 py-0.5 text-[10px] font-medium">Before</figcaption>
              </figure>
              <figure className="relative overflow-hidden rounded-xl border border-border">
                <Image src="/images/driveway-after.webp" alt="Same driveway after pressure washing" width={300} height={220} className="aspect-[4/3] object-cover" />
                <figcaption className="absolute left-1.5 top-1.5 rounded-md bg-background/90 px-1.5 py-0.5 text-[10px] font-medium">After</figcaption>
              </figure>
            </div>
            <div className="mt-2 flex items-center gap-3 rounded-xl border border-border bg-background px-3 py-2.5">
              <Wallet className="size-4 text-primary" aria-hidden />
              <div className="flex-1 leading-tight">
                <p className="text-xs text-muted-foreground">e-Transfer to</p>
                <p className="text-sm font-medium">pay@riversidewc.ca</p>
              </div>
              <span className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium">
                <Copy className="size-3" aria-hidden />
                Copy
              </span>
            </div>
          </Step>
        </ol>
      </div>
    </section>
  )
}

function Step({ n, title, body, children }: { n: string; title: string; body: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-col rounded-3xl border border-border bg-subtle p-2 lg:row-span-2 lg:grid lg:grid-rows-subgrid lg:gap-0">
      <div className="flex-1 rounded-[1.2rem] p-4">{children}</div>
      <div className="rounded-[1.2rem] border border-border bg-background p-6">
        <p className="font-mono text-xs font-medium text-primary-strong">{n}</p>
        <h3 className="mt-2 text-xl font-semibold tracking-tight">{title}</h3>
        <p className="mt-2 text-pretty leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </li>
  )
}
