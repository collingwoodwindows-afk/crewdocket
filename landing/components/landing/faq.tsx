import { Plus } from 'lucide-react'
import { SectionHeading } from './section-heading'
import { CONTACT_EMAIL } from '@/lib/site'

const FAQS = [
  {
    q: 'What does it cost?',
    a: "Your first 30 days are free. You add a card when you start, and nothing is charged until the 30 days are up. After that it's $49 CAD a month for the whole business, crew included. Cancel anytime before then and you pay nothing.",
  },
  {
    q: 'Do I really never have to type?',
    a: 'For the everyday stuff, no. Paste a screenshot, tap a prompt, say it out loud or text your CrewDocket number. You can still edit anything by hand whenever you want.',
  },
  {
    q: 'What if the AI gets something wrong?',
    a: "Anything that books, sends or charges shows up as a confirmation card first. You see the exact client, address, time, price and tax, and nothing happens until you tap confirm. Read-only questions like \u201cwho's on tomorrow?\u201d just answer.",
  },
  {
    q: 'Does it handle HST, GST and PST?',
    a: 'Yes. Set your province once and quotes, invoices and expenses use the right rates automatically, including split GST and PST provinces.',
  },
  {
    q: 'How do customers pay me?',
    a: 'Invoices show your Interac e-Transfer email with a one-tap copy button, so customers can pay from their banking app. Overdue invoices get a friendly reminder with one tap.',
  },
  {
    q: 'Can I bring my clients over from Jobber or QuickBooks?',
    a: 'Yes. Export a CSV and import it in one click. Your clients, addresses and phone numbers come across.',
  },
  {
    q: 'Does my whole crew need to pay?',
    a: 'No. Add as many crew members as you want. They see their stops, checklists and what they earned. There are no per-user fees.',
  },
]

export function Faq() {
  return (
    <section id="questions" aria-labelledby="faq-title" className="border-t border-border bg-subtle py-24 md:py-32">
      <div className="mx-auto grid max-w-6xl gap-12 px-5 md:px-8 lg:grid-cols-[0.8fr_1.2fr]">
        <div className="flex flex-col gap-6 lg:sticky lg:top-28 lg:self-start">
          <SectionHeading id="faq-title" eyebrow="FAQ" title="Questions crews ask us." />
          <p className="text-muted-foreground">
            Something else?{' '}
            <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-primary-strong underline-offset-4 hover:underline">
              Email us
            </a>{' '}
            — a real person in Ontario replies.
          </p>
        </div>
        <div className="overflow-hidden rounded-2xl border border-border bg-background">
          {FAQS.map((f) => (
            <details key={f.q} className="group border-b border-border last:border-0">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 px-6 py-5 text-left font-medium [&::-webkit-details-marker]:hidden">
                {f.q}
                <Plus className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-45" aria-hidden />
              </summary>
              <p className="-mt-1 px-6 pb-5 text-pretty leading-relaxed text-muted-foreground">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
