import { ArrowRight } from 'lucide-react'
import { Logo } from './logo'
import { APP_URL, CONTACT_EMAIL, NAV_LINKS, TRADE_PAGES } from '@/lib/site'

export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="bg-forest text-white">
      <div className="mx-auto grid max-w-7xl items-end gap-10 px-5 py-24 md:px-8 md:py-36 lg:grid-cols-[1.7fr_1fr] lg:gap-16">
        <h2 id="cta-title" className="max-w-[15ch] text-balance text-[clamp(2.75rem,6.4vw,5.5rem)] font-semibold leading-[0.96] tracking-[-0.05em]">
          Your next booking is already in your texts.
        </h2>
        <div className="flex flex-col items-start gap-7">
          <p className="max-w-sm text-pretty text-lg leading-relaxed text-white/75">
            Paste your first screenshot and watch it become a booked job.
          </p>
          <a
            href={APP_URL}
            className="group flex h-13 items-center gap-2 rounded-xl bg-white px-7 text-base font-semibold text-forest transition-colors hover:bg-mint focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            Start your 30 days free
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </a>
        </div>
      </div>
    </section>
  )
}

const FREE_RESOURCES = [
  { href: 'https://crewdocket.com/free-invoice-maker', label: 'Free invoice maker' },
  { href: 'https://crewdocket.com/window-cleaning-quote-template', label: 'Window cleaning quote template' },
  { href: 'https://crewdocket.com/job-price-calculator', label: 'Job price calculator' },
  { href: 'https://crewdocket.com/hst-gst-calculator', label: 'HST & GST calculator' },
  { href: 'https://crewdocket.com/window-cleaning-prices-ontario', label: 'Window cleaning prices' },
  { href: 'https://crewdocket.com/eavestrough-cleaning-prices-ontario', label: 'Eavestrough cleaning prices' },
  { href: 'https://crewdocket.com/pressure-washing-prices-ontario', label: 'Pressure washing prices' },
  { href: 'https://crewdocket.com/snow-removal-prices-ontario', label: 'Snow removal prices' },
  { href: 'https://crewdocket.com/lawn-mowing-prices-ontario', label: 'Lawn mowing prices' },
  { href: 'https://crewdocket.com/moving-from-jobber', label: 'Moving from Jobber' },
]

export function SiteFooter() {
  return (
    <footer>
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-x-6 gap-y-12 px-5 pb-14 pt-16 md:grid-cols-[1.5fr_1fr_1fr_1fr] md:px-8 [&>:first-child]:col-span-2 md:[&>:first-child]:col-span-1">
        <div className="flex flex-col gap-4">
          <Logo />
          <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
            Zero-typing office software for Canadian outdoor crews. Made in Collingwood, Ontario.
          </p>
        </div>
        <nav aria-label="Trades" className="flex flex-col gap-3">
          <p className="text-sm font-medium">Trades</p>
          <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
            {TRADE_PAGES.map((t) => (
              <li key={t.href}>
                <a href={t.href} className="hover:text-foreground">
                  {t.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Product" className="flex flex-col gap-3">
          <p className="text-sm font-medium">Product</p>
          <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="hover:text-foreground">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Resources" className="col-span-2 flex flex-col gap-3 md:col-span-1">
          <p className="text-sm font-medium">Resources</p>
          <ul className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-1 text-muted-foreground">
            <li>
              <a href="https://crewdocket.com/help" className="hover:text-foreground">
                Help centre
              </a>
            </li>
            <li>
              <a href="https://crewdocket.com/whats-new" className="hover:text-foreground">
                What&apos;s new
              </a>
            </li>
            <li>
              <a href="https://crewdocket-demo.web.app/" className="hover:text-foreground">
                Try a sample business
              </a>
            </li>
            {FREE_RESOURCES.map((r) => (
              <li key={r.href}>
                <a href={r.href} className="hover:text-foreground">
                  {r.label}
                </a>
              </li>
            ))}
            <li>
              <a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-foreground">
                Contact
              </a>
            </li>
          </ul>
        </nav>
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-5 py-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-8">
          <p>{`\u00a9 ${new Date().getFullYear()} CrewDocket. Built in Canada.`}</p>
          <nav aria-label="Legal" className="flex items-center gap-5">
            <a href="https://crewdocket.com/privacy" className="hover:text-foreground">
              Privacy
            </a>
            <a href="https://crewdocket.com/terms" className="hover:text-foreground">
              Terms
            </a>
          </nav>
        </div>
      </div>
    </footer>
  )
}
