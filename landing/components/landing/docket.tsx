import { APP_URL } from '@/lib/site'

const DEMO_URL = 'https://crewdocket-demo.web.app/'
const mono = 'font-mono'
const display = 'font-display font-extrabold tracking-[-0.05em]'

function Perf() {
  return <div aria-hidden className="dk-perf h-3" />
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <span className={`${mono} border-b border-dashed border-[#D8D0C0] py-2.5 text-xs uppercase tracking-[0.06em] text-[#6A6355]`}>{k}</span>
      <span className="border-b border-dashed border-[#D8D0C0] py-2.5">{children}</span>
    </>
  )
}

export function DocketHero() {
  return (
    <section className="mx-auto grid max-w-[1320px] items-center gap-14 px-5 pb-24 pt-10 md:px-10 md:pt-14 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-7">
        <p className={`${mono} flex items-center gap-2.5 text-[12.5px] uppercase tracking-[0.06em] text-[#514B3F]`}>
          <span className="size-2 rounded-full bg-[#0F9D63]" />Office software for Canadian outdoor crews
        </p>
        <h1 className={`${display} text-[clamp(56px,7.4vw,112px)] leading-[0.9]`}>
          Customer texts in. <span className="text-primary">Paid jobs out.</span>
        </h1>
        <p className="max-w-[520px] text-[19px] leading-normal text-[#3B372F]">
          Paste the customer&apos;s text, or just say it. CrewDocket writes up the quote or booking from your price book with the right provincial tax. You check it, tap once, done.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <a href={APP_URL} className="rounded-xl bg-primary px-6 py-4 text-base font-semibold text-white transition-colors hover:bg-primary-strong">Start 30 days free</a>
          <a href={DEMO_URL} className="rounded-xl border-[1.5px] border-foreground px-5 py-4 text-base font-semibold transition-colors hover:bg-foreground hover:text-background">Try a sample business</a>
        </div>
        <p className={`${mono} text-[12.5px] text-[#6A6355]`}>$49 CAD a month · whole crew included · HST, GST &amp; PST built in</p>
      </div>

      <div className="mx-auto flex w-full min-w-0 max-w-[520px] flex-col gap-5">
        <div className="dk-a1 flex max-w-[84%] flex-col gap-1.5 self-start">
          <span className={`${mono} text-[11.5px] text-[#6A6355]`}>Text from Sarah K. · 7:42 pm</span>
          <p className="rounded-[20px_20px_20px_6px] bg-[#E2DCCF] px-[18px] py-3.5 text-base leading-snug">Hi! Could you do the outside windows and clean the gutters Thursday? 46 Bayfield St.</p>
        </div>
        <div className="dk-a2 overflow-hidden rounded-md bg-[#FFFDF7] shadow-[0_1px_0_rgba(0,0,0,.04),0_30px_60px_-24px_rgba(40,32,15,.35)]">
          <div className="flex items-center justify-between bg-foreground px-6 py-4 text-background">
            <span className={`${mono} text-xs uppercase tracking-[0.1em]`}>Booking · No. 1042</span>
            <span className={`${mono} text-xs text-[#3FD39A]`}>Ready to confirm</span>
          </div>
          <Perf />
          <div className="flex flex-col px-6 pb-6 pt-2.5">
            <div className="grid grid-cols-[110px_1fr] text-[15px]">
              <Row k="Client"><span className="font-medium">Sarah Kowalski</span> <span className={`${mono} ml-1.5 rounded bg-primary-soft px-1.5 py-0.5 text-[11px] text-primary`}>NEW</span></Row>
              <Row k="Address">46 Bayfield St, Barrie ON</Row>
              <Row k="When">Thursday · 9:00 am · Mike</Row>
              <Row k="Work">Exterior windows + gutters</Row>
            </div>
            <div className={`${mono} flex flex-col gap-1.5 py-4 text-[13.5px]`}>
              <div className="flex justify-between"><span className="text-[#6A6355]">Subtotal</span><span>$285.00</span></div>
              <div className="flex justify-between"><span className="text-[#6A6355]">HST 13% (ON)</span><span>$37.05</span></div>
              <div className="flex justify-between border-t-2 border-foreground pt-2 text-[17px] font-bold"><span>Total</span><span>$322.05</span></div>
            </div>
            <div className="flex gap-2.5" aria-hidden>
              <span className="flex-1 rounded-[10px] bg-primary py-3.5 text-center text-[15px] font-semibold text-white">Confirm &amp; book</span>
              <span className="rounded-[10px] border-[1.5px] border-[#CFC6B4] px-[18px] py-3.5 text-[15px] font-semibold">Edit</span>
            </div>
          </div>
        </div>
        <p className={`${mono} text-center text-[11.5px] text-[#6A6355]`}>Sample business. Nothing books or sends until you tap.</p>
      </div>
    </section>
  )
}

const trades = ['Window cleaning', 'Pressure washing', 'Eavestroughs', 'Lawn & landscape', 'Snow removal', 'Holiday lighting', 'Painting']

export function TradesBand() {
  return (
    <section aria-label="Built for" className="bg-foreground text-background">
      <div className="mx-auto flex max-w-[1320px] flex-wrap items-center gap-x-8 gap-y-3 px-5 py-5 font-display text-[21px] font-bold tracking-[-0.02em] md:px-10">
        <span className={`${mono} text-xs font-normal uppercase tracking-[0.08em] text-[#9C9483]`}>Built for</span>
        {trades.map((t, i) => (
          <span key={t} className="flex items-center gap-8">
            {t}
            {i < trades.length - 1 && <span className="text-[#3FD39A]">/</span>}
          </span>
        ))}
      </div>
    </section>
  )
}

const copies = [
  { tone: 'White copy', kind: 'Quote', bg: 'bg-[#FFFDF7]', ink: 'text-[#3B372F]', cmd: 'text-primary', quote: 'Quote the Hendersons for gutters', title: 'Priced from your own price book.', body: 'Line items, your rates, tax right for your province. Ready to send as a link.', shift: '' },
  { tone: 'Yellow copy', kind: 'Booking', bg: 'bg-[#F7E8A6]', ink: 'text-[#3E3512]', cmd: 'text-[#5A4A10]', quote: 'Move Thursday to Friday', title: 'The day sheet, crew and route.', body: 'Rain day? Every job moves at the same times, and the heads-up texts are written for you.', shift: 'lg:translate-y-7' },
  { tone: 'Pink copy', kind: 'Invoice', bg: 'bg-[#F4CFCB]', ink: 'text-[#4A2622]', cmd: 'text-[#7A3A33]', quote: 'Mike paid cash', title: 'Done means invoiced, then paid.', body: "Before and after photos, Interac e-Transfer with a copy button, and polite chasing when it's late.", shift: 'lg:translate-y-14' },
]

export function ThreeCopies() {
  return (
    <section id="how" className="mx-auto flex max-w-[1320px] flex-col gap-14 px-5 pb-36 pt-28 md:px-10 md:pt-32">
      <div className="grid items-end gap-10 lg:grid-cols-2">
        <h2 className={`${display} text-[clamp(44px,5vw,76px)] leading-[0.95]`}>Every job gets three copies. <span className="text-[#8A8270]">You type none of them.</span></h2>
        <p className="max-w-md text-[17.5px] leading-relaxed text-[#3B372F] lg:justify-self-end">The old carbon docket had a white, a yellow and a pink. CrewDocket keeps the idea and drops the pen: the quote, the booking and the invoice all write themselves.</p>
      </div>
      <div className="grid items-start gap-6 md:grid-cols-3">
        {copies.map((c) => (
          <article key={c.kind} className={`overflow-hidden rounded-md shadow-[0_20px_40px_-26px_rgba(40,32,15,.4)] ${c.bg} ${c.shift}`}>
            <div className={`${mono} flex justify-between px-[22px] py-[18px] text-xs uppercase tracking-[0.08em]`}><span>{c.tone}</span><span className="opacity-70">{c.kind}</span></div>
            <Perf />
            <div className="flex flex-col gap-3 px-[22px] pb-[26px] pt-3.5">
              <p className={`${mono} text-[13px] ${c.cmd}`}>&ldquo;{c.quote}&rdquo;</p>
              <h3 className="font-display text-[28px] font-bold leading-[1.05] tracking-[-0.03em]">{c.title}</h3>
              <p className={`text-[15.5px] leading-relaxed ${c.ink}`}>{c.body}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

const included = ['Unlimited crew members', 'AI assistant for bookings', 'Quotes, scheduling, invoices', 'Crew pay tracking', 'HST, GST and PST', 'Interac e-Transfer and cards', 'Lead inbox and quote form', 'Phone and desktop', 'CSV import from Jobber or QuickBooks', 'A confirm on every money action, and Undo']

export function DocketPricing() {
  return (
    <section id="pricing" className="mx-auto grid max-w-[1320px] items-start gap-12 px-5 py-28 md:px-10 md:py-32 lg:grid-cols-2">
      <div className="flex flex-col gap-5">
        <p className={`${mono} text-[12.5px] uppercase tracking-[0.06em] text-[#514B3F]`}>Pricing</p>
        <h2 className={`${display} text-[clamp(44px,5vw,76px)] leading-[0.95]`}>One price. <span className="text-primary">The whole crew.</span></h2>
        <p className="max-w-[460px] text-[17.5px] leading-relaxed text-[#3B372F]">No per-seat fees. Start a 30-day trial with a card, cancel any time, export your data any time. Prices in Canadian dollars.</p>
      </div>
      <div className="overflow-hidden rounded-md border-[1.5px] border-foreground bg-[#FFFDF7] shadow-[14px_14px_0_var(--primary)]">
        <div className="flex flex-wrap items-baseline justify-between gap-4 px-7 py-6">
          <span className={`${display} text-7xl leading-none`}>$49<span className="text-[22px] tracking-[-0.02em] text-[#6A6355]"> CAD / month</span></span>
          <span className={`${mono} rounded-md bg-primary-soft px-2.5 py-1.5 text-[12.5px] text-primary`}>30 days free</span>
        </div>
        <Perf />
        <ul className="grid gap-x-6 px-7 pb-2 pt-4 text-[15px] sm:grid-cols-2">
          {included.map((i) => <li key={i} className="border-b border-dashed border-[#D8D0C0] py-2.5">{i}</li>)}
        </ul>
        <div className="px-7 pb-7 pt-5"><a href={APP_URL} className="block rounded-xl bg-primary py-4 text-center text-base font-semibold text-white transition-colors hover:bg-primary-strong">Start 30 days free</a></div>
      </div>
    </section>
  )
}

export function DocketFinalCta() {
  return (
    <section aria-labelledby="cta-title" className="bg-primary text-white">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-12 px-5 py-28 md:px-10">
        <h2 id="cta-title" className={`${display} max-w-[1000px] text-[clamp(48px,6.6vw,104px)] leading-[0.92]`}>Your next booking is already sitting in your texts.</h2>
        <div className="flex flex-wrap gap-3">
          <a href={APP_URL} className="rounded-xl bg-white px-6 py-4 text-base font-bold text-primary">Start 30 days free</a>
          <a href={DEMO_URL} className="rounded-xl border-[1.5px] border-white/60 px-5 py-4 text-base font-semibold">Try a sample business</a>
        </div>
      </div>
    </section>
  )
}
