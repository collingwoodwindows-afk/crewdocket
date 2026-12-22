import { SectionHeading } from './section-heading'

// What sets CrewDocket apart: the assistant doesn't just answer, it does the
// work in the app, and every booking, text or dollar waits for your tap.
// Every example below is something the assistant can actually do today.
const ASKS: { say: string; does: string }[] = [
  { say: 'Book this', does: 'From a screenshot of a text thread: new client, job, price with HST, on the right day.' },
  { say: 'Move Thursday to Friday', does: 'Every job that day moves over at the same times. Ask and the heads-up texts are ready too.' },
  { say: 'Put Marcus on tomorrow', does: 'Assigns the crew and confirms the jobs in one go.' },
  { say: 'Mike paid cash', does: 'Marks the invoice paid and records who is holding the cash.' },
  { say: 'Quote the Hendersons for gutters', does: 'Lines from your price book, tax right for your province, ready to send.' },
  { say: 'Who owes me?', does: 'Answers straight away. Questions never need a confirm.' },
]

const GUARDS = [
  { title: 'Nothing happens until you tap', body: 'Every booking, text and charge shows up as a card first: client, time, price and tax.' },
  { title: 'Money asks twice', body: 'Marking something paid or paying your crew always asks “are you sure?” first.' },
  { title: 'Undo, right there', body: 'Dragged a job to the wrong day? Undo is on screen the moment it happens.' },
]

export function AskAnything() {
  return (
    <section id="assistant" aria-labelledby="assistant-title" className="bg-forest py-24 text-white md:py-32">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <div className="grid items-center gap-14 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:gap-20">
          <div>
            <SectionHeading
              id="assistant-title"
              onDark
              title={<>It doesn&apos;t just answer. <span className="text-mint">It does the work.</span></>}
              description="Say it the way you'd text your office. CrewDocket books, moves, quotes, invoices and chases, then shows you exactly what it's about to do."
            />
            <dl className="mt-12 border-t border-white/15">
              {ASKS.map(({ say, does }) => (
                <div key={say} className="grid gap-1 border-b border-white/15 py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:gap-8">
                  <dt className="text-xl font-semibold tracking-[-0.02em]">&ldquo;{say}&rdquo;</dt>
                  <dd className="text-pretty leading-relaxed text-white/70">{does}</dd>
                </div>
              ))}
            </dl>
          </div>

          <figure className="mx-auto flex w-full max-w-[380px] flex-col gap-4">
            <video
              className="aspect-[9/16] w-full rounded-[2rem] bg-black ring-1 ring-white/15"
              src="/video/crewdocket-screenshot-to-booked.mp4"
              poster="/video/crewdocket-screenshot-to-booked.jpg"
              autoPlay
              muted
              loop
              playsInline
              preload="none"
              aria-label="A customer's text screenshot becomes a booked job in CrewDocket in about 20 seconds"
            />
            <figcaption className="text-center text-sm text-white/60">
              Filmed in the real app with a made-up customer.
            </figcaption>
          </figure>
        </div>

        <ul className="mt-20 grid gap-10 md:grid-cols-3 md:gap-12">
          {GUARDS.map(({ title, body }) => (
            <li key={title}>
              <p className="text-lg font-semibold tracking-[-0.02em]">{title}</p>
              <p className="mt-2 text-pretty leading-relaxed text-white/70">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
