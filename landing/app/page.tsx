import { SiteHeader } from '@/components/landing/site-header'
import { Hero } from '@/components/landing/hero'
import { HowItWorks } from '@/components/landing/how-it-works'
import { AskAnything } from '@/components/landing/ask-anything'
import { ProductTour } from '@/components/landing/product-tour'
import { ActionFeed } from '@/components/landing/action-feed'
import { TruckSidekick } from '@/components/landing/truck-sidekick'
import { Compare } from '@/components/landing/compare'
import { Pricing } from '@/components/landing/pricing'
import { Faq } from '@/components/landing/faq'
import { FinalCta, SiteFooter } from '@/components/landing/site-footer'

export default function Page() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-foreground focus:px-3 focus:py-2 focus:text-background"
      >
        Skip to content
      </a>
      <SiteHeader />
      <main id="main">
        <Hero />
        <HowItWorks />
        <AskAnything />
        <ProductTour />
        <ActionFeed />
        <TruckSidekick />
        <Compare />
        <Pricing />
        <Faq />
        <FinalCta />
      </main>
      <SiteFooter />
    </>
  )
}
