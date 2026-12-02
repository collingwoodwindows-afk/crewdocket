import { CalendarClock, HandCoins, MessageSquareText, Receipt, ShieldCheck, Undo2, UserRoundPlus, Users } from 'lucide-react'
import { SectionHeading, Accent } from './section-heading'

// What sets CrewDocket apart: the assistant doesn't just answer, it does the
// work in the app, and every booking, text or dollar waits for your tap.
// Every example below is something the assistant can actually do today.
const ASKS: { icon: typeof Users; say: string; does: string }[] = [
  { icon: UserRoundPlus, say: 'Book this', does: 'From a screenshot of a text thread: new client, job, price with HST, on the right day.' },
  { icon: CalendarClock, say: 'Move Thursday to Friday', does: 'Every job on that day moves to Friday at the same times. Ask and it gets the heads-up texts ready too.' },
  { icon: Users, say: 'Put Marcus on tomorrow', does: 'Assigns the crew and confirms the jobs in one go.' },
  { icon: HandCoins, say: 'Mike paid cash', does: 'Marks the invoice paid and records who is holding the cash.' },
  { icon: Receipt, say: 'Quote the Hendersons for gutters', does: 'Lines from your price book, tax right for your province, ready to send.' },
  { icon: MessageSquareText, say: 'Who owes me?', does: 'Answers straight away. Questions never need a confirm.' },
]

export function AskAnything() {
  return (
    <section id="assistant" aria-labelledby="assistant-title" className="border-t border-border bg-subtle py-24 md:py-32">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <SectionHeading
          id="assistant-title"
          eyebrow="The assistant"
          align="center"
          title={<>It doesn&apos;t just answer. <Accent>It does the work.</Accent></>}
          description="Most office software means clicking through screen after screen. Tell CrewDocket what you want and it books, moves, quotes, invoices and chases for you, then shows you exactly what it's about to do."
        />

        <figure className="mx-auto mt-12 flex w-full max-w-[300px] flex-col items-center gap-3">
          <video
            className="aspect-[9/16] w-full rounded-[1.75rem] border border-border bg-foreground shadow-soft"
            src="/video/crewdocket-screenshot-to-booked.mp4"
            poster="/video/crewdocket-screenshot-to-booked.jpg"
            autoPlay
            muted
            loop
            playsInline
            preload="none"
            aria-label="A customer's text screenshot becomes a booked job in CrewDocket in about 20 seconds"
          />
          <figcaption className="text-center text-xs text-muted-foreground">
            Filmed in the real app with a made-up customer.
          </figcaption>
        </figure>

        <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {ASKS.map(({ icon: Icon, say, does }) => (
            <li key={say} className="flex flex-col gap-3 rounded-2xl border border-border bg-background p-5">
              <span className="flex items-center gap-2.5">
                <span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary-strong">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="font-semibold tracking-tight">&ldquo;{say}&rdquo;</span>
              </span>
              <span className="text-pretty text-sm leading-relaxed text-muted-foreground">{does}</span>
            </li>
          ))}
        </ul>

        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {[
            { icon: ShieldCheck, title: 'Nothing happens until you tap', body: 'Every booking, text and charge shows up as a card first: client, time, price and tax. Several at once? One tap does them all.' },
            { icon: HandCoins, title: 'Money asks twice', body: 'Marking something paid, paying your crew or recording who has the cash always asks “are you sure?” first, wherever you tap it.' },
            { icon: Undo2, title: 'Undo, right there', body: 'Dragged a job to the wrong day or confirmed the wrong batch? Undo is on screen the moment it happens.' },
          ].map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-2xl border border-primary/20 bg-primary-soft/50 p-5">
              <p className="flex items-center gap-2 font-semibold tracking-tight">
                <Icon className="size-4 text-primary" aria-hidden />
                {title}
              </p>
              <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
