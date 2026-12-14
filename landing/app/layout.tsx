import type { Metadata, Viewport } from 'next'
import { Geist, JetBrains_Mono, Bricolage_Grotesque } from 'next/font/google'
import './globals.css'

const geistSans = Geist({ subsets: ['latin'], variable: '--font-geist-sans' })
const geistMono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-geist-mono' })
const bricolage = Bricolage_Grotesque({ subsets: ['latin'], weight: ['500', '700', '800'], variable: '--font-bricolage' })

export const metadata: Metadata = {
  title: 'CrewDocket — Zero-typing office software for Canadian outdoor crews',
  description:
    'Prepare quotes and bookings from customer screenshots, then manage crew schedules and invoices online. Built for Canadian outdoor service crews.',
  metadataBase: new URL('https://crewdocket.com'),
  alternates: { canonical: '/' },
  icons: {
    icon: '/crewdocket-mark.svg',
    apple: '/apple-icon.png',
  },
  verification: { google: ['qMbBN-ZZEZH3N-rtfuJHvoNBfCB75p63o-v3-3FVFGA', 'r9XIxs3oAcJHXHXM2rmWzT2f9gth8C0BNTE4WaP9I-Q'] },
  openGraph: {
    type: 'website',
    siteName: 'CrewDocket',
    url: 'https://crewdocket.com/',
    title: 'CrewDocket — zero-typing office software for Canadian outdoor crews',
    description: 'Turn customer screenshots into quotes and bookings you can review. Manage crew schedules and invoices online.',
    images: [{ url: '/og.jpg', width: 2400, height: 1260 }],
  },
  twitter: { card: 'summary_large_image', images: ['/og.jpg'] },
}

// The same structured data the old page carried (search results).
const LD = "{\"@context\":\"https://schema.org\",\"@graph\":[\n    {\"@type\":\"Organization\",\"@id\":\"https://crewdocket.com/#org\",\"name\":\"CrewDocket\",\"url\":\"https://crewdocket.com/\",\"logo\":\"https://crewdocket.com/icon-512.png\",\"email\":\"crewdocket@gmail.com\",\"address\":{\"@type\":\"PostalAddress\",\"addressLocality\":\"Collingwood\",\"addressRegion\":\"ON\",\"addressCountry\":\"CA\"}},\n    {\"@type\":\"SoftwareApplication\",\"name\":\"CrewDocket\",\"url\":\"https://app.crewdocket.com/\",\"applicationCategory\":\"BusinessApplication\",\"operatingSystem\":\"Web\",\"description\":\"Quotes customers accept from their phone, a schedule your crew can read, crew pay and invoices, in one app for outdoor service crews. Built in Canada.\",\"publisher\":{\"@id\":\"https://crewdocket.com/#org\"}}\n  ]}"


export const viewport: Viewport = {
  colorScheme: 'light',
  themeColor: '#F1ECE2',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en-CA" className={`${geistSans.variable} ${geistMono.variable} ${bricolage.variable} bg-background`}>
      <body className="font-sans antialiased">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: LD }} />
        {children}
        <script src="/js/hit.js" defer />
      </body>
    </html>
  )
}
