import { ArrowRight } from 'lucide-react'
import { Logo } from './logo'
import { APP_URL, CONTACT_EMAIL, NAV_LINKS, TRADE_PAGES } from '@/lib/site'

export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="px-5 py-24 md:px-8 md:py-32">
      <div className="relative mx-auto max-w-6xl overflow-hidden rounded-[2rem] border border-border bg-background px-6 py-20 text-center shadow-soft md:py-28">
        <div aria-hidden className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_60%_70%_at_50%_0%,black,transparent)]" />
        <div className="relative mx-auto flex max-w-3xl flex-col items-center gap-7">
          <h2 id="cta-title" className="text-balance text-4xl font-semibold leading-[1.05] tracking-[-0.04em] md:text-6xl">
            Your next booking is already sitting in your texts.
          </h2>
          <p className="max-w-lg text-pretty text-lg text-muted-foreground">
            Sign up in under a minute. Paste your first screenshot and watch it become a booked job.
          </p>
          <a
            href={APP_URL}
            className="group flex h-12 items-center gap-2 rounded-xl bg-primary-strong px-6 text-[15px] font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_1px_2px_rgb(15_23_42/0.12)] transition-colors hover:bg-primary-strong/90"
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
    <footer className="border-t border-border">
      <div className="mx-auto grid max-w-7xl gap-12 px-5 pb-10 pt-16 md:grid-cols-[1.5fr_1fr_1fr_1fr] md:px-8">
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
        <nav aria-label="Resources" className="flex flex-col gap-3">
          <p className="text-sm font-medium">Resources</p>
          <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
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
