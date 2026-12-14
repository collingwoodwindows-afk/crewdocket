import { SiteHeader } from '@/components/landing/site-header'
import { DocketHero, TradesBand, ThreeCopies, DocketPricing, DocketFinalCta } from '@/components/landing/docket'
import { ProductTour } from '@/components/landing/product-tour'
import { ActionFeed } from '@/components/landing/action-feed'
import { Compare } from '@/components/landing/compare'
import { Faq } from '@/components/landing/faq'
import { SiteFooter } from '@/components/landing/site-footer'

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
        <DocketHero />
        <TradesBand />
        <ThreeCopies />
        <ProductTour />
        <ActionFeed />
        <Compare />
        <DocketPricing />
        <Faq />
        <DocketFinalCta />
      </main>
      <SiteFooter />
    </>
  )
}
