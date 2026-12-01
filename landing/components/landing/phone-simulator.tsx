'use client'

import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  BatteryFull,
  Camera,
  Check,
  CheckCircle2,
  CloudRain,
  Fuel,
  ImagePlus,
  Loader2,
  type LucideIcon,
  MapPin,
  MessageSquareText,
  Mic,
  Receipt,
  Signal,
  Sparkles,
  Sun,
  Users,
  Wifi,
} from 'lucide-react'
import { cn } from '@/lib/utils'

export type ScenarioId = 'screenshot' | 'rain' | 'reminders' | 'tomorrow' | 'expense' | 'unknown'

export type Run = {
  id: number
  scenario: ScenarioId
  text?: string
  via?: 'voice' | 'text' | 'chip'
}

export const PROMPTS: { id: Exclude<ScenarioId, 'unknown'>; label: string; icon: LucideIcon; command: string }[] = [
  { id: 'screenshot', label: 'Paste text screenshot', icon: Camera, command: '' },
  { id: 'rain', label: 'Move rain day', icon: CloudRain, command: 'Move Thursday to Friday, rain coming' },
  { id: 'reminders', label: 'Send unpaid reminders', icon: Receipt, command: 'Send reminders for unpaid invoices' },
  { id: 'tomorrow', label: "Who's on tomorrow?", icon: Users, command: "Who's on tomorrow?" },
  { id: 'expense', label: 'Log gas receipt', icon: Fuel, command: 'spent $84.75 gas at Petro-Canada' },
]

export function matchScenario(text: string): ScenarioId {
  const t = text.toLowerCase()
  if (/(rain|weather|move|reschedul)/.test(t)) return 'rain'
  if (/(unpaid|remind|overdue|owe|chase)/.test(t)) return 'reminders'
  if (/(tomorrow|who'?s on|today|schedule|stops)/.test(t)) return 'tomorrow'
  if (/(spent|gas|fuel|receipt|expense)/.test(t)) return 'expense'
  if (/(book|quote|screenshot|\$)/.test(t)) return 'screenshot'
  return 'unknown'
}

const THINKING: Record<ScenarioId, string[]> = {
  screenshot: ['Read the text in the screenshot', 'New client: Sarah Kowalski', 'Priced with 13% Ontario HST'],
  rain: ['Checked the 7-day forecast', 'Found 3 outdoor jobs on Thursday', 'Friday is clear for all 3'],
  reminders: ['Found 2 invoices past due', 'Drafted friendly e-Transfer reminders'],
  tomorrow: ['Pulled tomorrow’s schedule'],
  expense: ['Read the receipt amount', 'Split out 13% HST'],
  unknown: ['Looked for a matching action'],
}

export function PhoneSimulator({ run, onRun }: { run: Run | null; onRun: (run: Omit<Run, 'id'>) => void }) {
  const [draft, setDraft] = useState('')

  function submit() {
    const text = draft.trim()
    if (!text) return
    onRun({ scenario: matchScenario(text), text, via: 'text' })
    setDraft('')
  }

  return (
    <div className="relative mx-auto w-full max-w-[380px]">
      <div className="shadow-device relative rounded-[3rem] bg-slate-900 p-[10px] ring-1 ring-slate-900/10">
        <div className="relative flex h-[680px] flex-col overflow-hidden rounded-[2.4rem] bg-subtle">
          <StatusBar />
          <AppBar />
          <Stream key={run?.id ?? 'idle'} run={run} />
          <Composer
            draft={draft}
            setDraft={setDraft}
            onSubmit={submit}
            onChip={(p) =>
              onRun({ scenario: p.id, text: p.command || undefined, via: p.id === 'screenshot' ? undefined : 'chip' })
            }
            onPasteImage={() => onRun({ scenario: 'screenshot' })}
            onVoice={() => onRun({ scenario: 'tomorrow', text: "Who's on tomorrow?", via: 'voice' })}
            activeId={run?.scenario}
          />
        </div>
      </div>
    </div>
  )
}

function StatusBar() {
  return (
    <div className="relative flex h-11 shrink-0 items-center justify-between bg-background px-7 text-[13px] font-semibold">
      <span>9:41</span>
      <span aria-hidden className="absolute left-1/2 top-2.5 h-[26px] w-[92px] -translate-x-1/2 rounded-full bg-slate-900" />
      <span className="flex items-center gap-1" aria-hidden>
        <Signal className="size-3.5" />
        <Wifi className="size-3.5" />
        <BatteryFull className="size-4" />
      </span>
    </div>
  )
}

function AppBar() {
  return (
    <div className="flex shrink-0 items-center justify-between border-b border-border bg-background px-4 pb-3 pt-1">
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary-soft text-primary-strong">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="leading-tight">
          <p className="text-[13px] font-semibold">Tell CrewDocket what to do</p>
          <p className="text-[11px] text-muted-foreground">Riverside Window Care</p>
        </div>
      </div>
      <span className="flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-medium text-primary-strong">
        <span className="size-1.5 rounded-full bg-primary" aria-hidden />
        Live
      </span>
    </div>
  )
}

function Stream({ run }: { run: Run | null }) {
  const [stage, setStage] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!run) return
    const t1 = setTimeout(() => setStage(1), 450)
    const t2 = setTimeout(() => setStage(2), 1700)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [run])

  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [stage, confirmed])

  return (
    <div
      ref={ref}
      className="no-scrollbar flex flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-4 [mask-image:linear-gradient(to_bottom,transparent,black_2.5rem)]"
      aria-live="polite"
      aria-label="Demo conversation"
    >
      <Greeting />
      {run ? (
        <>
          <UserMessage run={run} />
          {stage >= 1 ? <Thinking steps={THINKING[run.scenario]} done={stage >= 2} /> : null}
          {stage >= 2 ? (
            <div className="animate-rise">
              <ResultCard scenario={run.scenario} confirmed={confirmed} onConfirm={() => setConfirmed(true)} />
            </div>
          ) : null}
        </>
      ) : (
        <p className="mx-auto mt-auto max-w-[15rem] text-balance text-center text-[11px] leading-relaxed text-muted-foreground">
          Tap a prompt below, or type a command like <span className="font-medium text-foreground">{'"move tomorrow to Friday"'}</span>
        </p>
      )}
    </div>
  )
}

function Greeting() {
  return (
    <div className="rounded-2xl border border-border bg-background p-3.5 shadow-[0_1px_2px_rgb(15_23_42/0.04)]">
      <p className="text-[11px] text-muted-foreground">Good morning, Jordan</p>
      <p className="mt-0.5 text-[15px] font-semibold tracking-tight">3 jobs today · $640 on the board</p>
      <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Sun className="size-3.5 text-warning" aria-hidden />
        Clear until Thursday — rain likely Thu afternoon
      </div>
    </div>
  )
}

function UserMessage({ run }: { run: Run }) {
  if (run.scenario === 'screenshot' && !run.text) {
    return (
      <div className="ml-auto flex w-[78%] flex-col items-end gap-1 animate-rise">
        <div className="w-full overflow-hidden rounded-2xl rounded-br-md border border-border bg-background p-1.5 shadow-[0_1px_2px_rgb(15_23_42/0.06)]">
          <div className="rounded-xl bg-slate-100 p-2.5">
            <div className="mb-2 flex items-center justify-between text-[9px] text-slate-500">
              <span className="font-semibold text-slate-700">Sarah K.</span>
              <span>Messages · 8:12 AM</span>
            </div>
            <p className="w-[92%] rounded-2xl rounded-bl-sm bg-white px-2.5 py-2 text-[11px] leading-snug text-slate-800 shadow-[0_1px_1px_rgb(15_23_42/0.05)]">
              Can you do exterior windows + gutters at 48 Bayfield St Thursday at 1pm? $285 works
            </p>
          </div>
        </div>
        <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <ImagePlus className="size-3" aria-hidden />
          Screenshot pasted
        </span>
      </div>
    )
  }
  return (
    <div className="ml-auto flex max-w-[80%] flex-col items-end gap-1 animate-rise">
      <p className="rounded-2xl rounded-br-md bg-slate-900 px-3.5 py-2 text-[13px] leading-snug text-white">{run.text}</p>
      {run.via === 'voice' ? (
        <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <Mic className="size-3" aria-hidden />
          Voice · 0:02
        </span>
      ) : null}
    </div>
  )
}

function Thinking({ steps, done }: { steps: string[]; done: boolean }) {
  return (
    <div className="flex items-start gap-2 animate-rise">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-strong">
        <Sparkles className="size-3" aria-hidden />
      </span>
      <ul className="flex flex-col gap-1 pt-1">
        {steps.map((s) => (
          <li key={s} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {done ? (
              <Check className="size-3 text-primary" aria-hidden />
            ) : (
              <Loader2 className="size-3 animate-spin" aria-hidden />
            )}
            {s}
          </li>
        ))}
      </ul>
    </div>
  )
}

function ResultCard({
  scenario,
  confirmed,
  onConfirm,
}: {
  scenario: ScenarioId
  confirmed: boolean
  onConfirm: () => void
}) {
  switch (scenario) {
    case 'screenshot':
      return (
        <ActionCard
          kind="New booking"
          confirmLabel="Confirm & book"
          doneLabel="Booked · confirmation texted to Sarah"
          confirmed={confirmed}
          onConfirm={onConfirm}
          after={
            <FollowUp
              icon={Receipt}
              title="Invoice #1042 ready"
              detail="$322.05 · Interac e-Transfer · sends when job is done"
            />
          }
        >
          <Field label="Client" value="Sarah Kowalski" tag="New" />
          <Field label="Address" value="48 Bayfield St, Barrie ON" />
          <Field label="When" value="Thursday · 1:00 pm" />
          <Field label="Service" value="Exterior windows + gutters" />
          <Totals subtotal="$285.00" taxLabel="HST 13% (ON)" tax="$37.05" total="$322.05" />
        </ActionCard>
      )
    case 'rain':
      return (
        <ActionCard
          kind="Reschedule"
          confirmLabel="Move & text 3 customers"
          doneLabel="3 jobs moved · 3 texts sent"
          confirmed={confirmed}
          onConfirm={onConfirm}
        >
          <div className="mb-1 grid grid-cols-2 gap-1.5">
            <div className="flex items-center gap-1.5 rounded-lg bg-info-soft px-2 py-1.5 text-[11px] text-info">
              <CloudRain className="size-3.5" aria-hidden />
              Thu · 80% rain
            </div>
            <div className="flex items-center gap-1.5 rounded-lg bg-primary-soft px-2 py-1.5 text-[11px] text-primary-strong">
              <Sun className="size-3.5" aria-hidden />
              Fri · clear
            </div>
          </div>
          {[
            ['Mike Chen', 'Windows', '9:00'],
            ['Priya Patel', 'Gutters', '11:30'],
            ['Dan Okafor', 'Pressure wash', '2:00'],
          ].map(([name, svc, time]) => (
            <div key={name} className="flex items-center justify-between border-b border-border py-1.5 last:border-0">
              <div className="leading-tight">
                <p className="text-[12px] font-medium">{name}</p>
                <p className="text-[10px] text-muted-foreground">{svc}</p>
              </div>
              <p className="flex items-center gap-1 text-[11px] tabular-nums">
                <span className="text-muted-foreground line-through">Thu {time}</span>
                <ArrowRight className="size-3 text-muted-foreground" aria-hidden />
                <span className="font-medium text-primary-strong">Fri {time}</span>
              </p>
            </div>
          ))}
          <TextPreview text="Hi Mike, rain’s coming Thursday so we moved your window cleaning to Fri at 9:00am. Reply 1 to confirm. – Riverside" />
        </ActionCard>
      )
    case 'reminders':
      return (
        <ActionCard
          kind="Payment reminders"
          confirmLabel="Send 2 reminders"
          doneLabel="2 reminders sent by text"
          confirmed={confirmed}
          onConfirm={onConfirm}
        >
          {[
            ['Harbour Point Dental', '#1005 · 14 days late', '$2,712.00'],
            ['Curtis Behn', '#1011 · 6 days late', '$395.50'],
          ].map(([name, meta, amt]) => (
            <div key={name} className="flex items-center justify-between border-b border-border py-1.5 last:border-0">
              <div className="leading-tight">
                <p className="text-[12px] font-medium">{name}</p>
                <p className="text-[10px] text-warning">{meta}</p>
              </div>
              <p className="text-[12px] font-semibold tabular-nums">{amt}</p>
            </div>
          ))}
          <TextPreview text="Hi Curtis, friendly reminder that invoice #1011 for $395.50 is due. e-Transfer to pay@riversidewc.ca. Thanks!" />
        </ActionCard>
      )
    case 'tomorrow':
      return (
        <div className="overflow-hidden rounded-2xl border border-border bg-background shadow-[0_1px_2px_rgb(15_23_42/0.05)]">
          <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
            <p className="text-[12px] font-semibold">Tomorrow · 3 stops</p>
            <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">Read only</span>
          </div>
          <ul className="px-3.5">
            {[
              ['8:30', 'Linda Ng', '22 Maple Cres', 'Marcus'],
              ['11:00', 'Tom Reyes', '5 Harbour Rd', 'Marcus'],
              ['2:30', 'Grace Lam', '310 Hurontario', 'Priya'],
            ].map(([time, name, addr, crew]) => (
              <li key={name} className="flex items-center gap-3 border-b border-border py-2 last:border-0">
                <span className="w-9 text-[11px] font-semibold tabular-nums">{time}</span>
                <div className="flex-1 leading-tight">
                  <p className="text-[12px] font-medium">{name}</p>
                  <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <MapPin className="size-2.5" aria-hidden />
                    {addr}
                  </p>
                </div>
                <span className="text-[10px] text-muted-foreground">{crew}</span>
              </li>
            ))}
          </ul>
          <p className="border-t border-border bg-subtle px-3.5 py-2 text-[11px] text-muted-foreground">
            $865 booked · 2 crew · clear, 7°
          </p>
        </div>
      )
    case 'expense':
      return (
        <ActionCard
          kind="Expense"
          confirmLabel="Log expense"
          doneLabel="Logged to Truck 1 · HST claimable"
          confirmed={confirmed}
          onConfirm={onConfirm}
        >
          <Field label="Vendor" value="Petro-Canada" />
          <Field label="Category" value="Fuel · Truck 1" />
          <Totals subtotal="$75.00" taxLabel="HST 13% (ON)" tax="$9.75" total="$84.75" />
        </ActionCard>
      )
    default:
      return (
        <div className="rounded-2xl border border-border bg-background p-3.5 text-[12px] leading-relaxed text-muted-foreground">
          {'In this demo, try one of the prompts below. In the app, you can type anything, like "book Dave Miller for gutters Tuesday at 10am for $220".'}
        </div>
      )
  }
}

function ActionCard({
  kind,
  children,
  confirmLabel,
  doneLabel,
  confirmed,
  onConfirm,
  after,
}: {
  kind: string
  children: React.ReactNode
  confirmLabel: string
  doneLabel: string
  confirmed: boolean
  onConfirm: () => void
  after?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-2xl border border-border bg-background shadow-[0_1px_2px_rgb(15_23_42/0.05),0_8px_24px_-12px_rgb(15_23_42/0.12)]">
        <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
          <p className="text-[12px] font-semibold">{kind}</p>
          {confirmed ? (
            <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-medium text-primary-strong">Done</span>
          ) : (
            <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-medium text-warning">Needs your OK</span>
          )}
        </div>
        <div className="px-3.5 py-2">{children}</div>
        <div className="px-3.5 pb-3.5">
          {confirmed ? (
            <p className="flex items-center justify-center gap-1.5 rounded-xl bg-primary-soft py-2.5 text-[12px] font-medium text-primary-strong">
              <CheckCircle2 className="size-4" aria-hidden />
              {doneLabel}
            </p>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded-xl border border-border px-3 py-2.5 text-[12px] font-medium text-muted-foreground"
                tabIndex={-1}
                aria-hidden
              >
                Edit
              </button>
              <button
                type="button"
                onClick={onConfirm}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary-strong py-2.5 text-[12px] font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.2)] transition-colors hover:bg-primary-strong/90"
              >
                <Check className="size-3.5" aria-hidden />
                {confirmLabel}
              </button>
            </div>
          )}
        </div>
      </div>
      {confirmed && after ? <div className="animate-rise">{after}</div> : null}
    </div>
  )
}

function Field({ label, value, tag }: { label: string; value: string; tag?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border py-1.5 last:border-0">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="flex items-center gap-1.5 text-right text-[12px] font-medium">
        {value}
        {tag ? (
          <span className="rounded bg-info-soft px-1 py-px text-[9px] font-semibold uppercase text-info">{tag}</span>
        ) : null}
      </span>
    </div>
  )
}

function Totals({ subtotal, taxLabel, tax, total }: { subtotal: string; taxLabel: string; tax: string; total: string }) {
  return (
    <div className="mt-1.5 rounded-xl bg-subtle px-3 py-2 tabular-nums">
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>Subtotal</span>
        <span>{subtotal}</span>
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{taxLabel}</span>
        <span>{tax}</span>
      </div>
      <div className="mt-1 flex justify-between border-t border-border pt-1 text-[13px] font-semibold">
        <span>Total</span>
        <span>{total}</span>
      </div>
    </div>
  )
}

function TextPreview({ text }: { text: string }) {
  return (
    <div className="mt-2 rounded-xl bg-subtle p-2.5">
      <p className="mb-1 flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
        <MessageSquareText className="size-3" aria-hidden />
        Text preview
      </p>
      <p className="text-[11px] leading-snug">{text}</p>
    </div>
  )
}

function FollowUp({ icon: Icon, title, detail }: { icon: LucideIcon; title: string; detail: string }) {
  return (
    <div className="flex items-center gap-2.5 rounded-2xl border border-border bg-background p-3">
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary-soft text-primary-strong">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="leading-tight">
        <p className="text-[12px] font-semibold">{title}</p>
        <p className="text-[10px] text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

function Composer({
  draft,
  setDraft,
  onSubmit,
  onChip,
  onPasteImage,
  onVoice,
  activeId,
}: {
  draft: string
  setDraft: (v: string) => void
  onSubmit: () => void
  onChip: (p: (typeof PROMPTS)[number]) => void
  onPasteImage: () => void
  onVoice: () => void
  activeId?: ScenarioId
}) {
  return (
    <div className="shrink-0 border-t border-border bg-background pb-5 pt-2.5">
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto px-3 pb-2.5" role="group" aria-label="Quick prompts">
        {PROMPTS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onChip(p)}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors',
              activeId === p.id
                ? 'border-primary/40 bg-primary-soft text-primary-strong'
                : 'border-border bg-background text-foreground hover:border-primary/40 hover:bg-primary-soft',
            )}
          >
            <p.icon className="size-3.5" aria-hidden />
            {p.label}
          </button>
        ))}
      </div>
      <form
        className="mx-3 flex items-center gap-1 rounded-2xl border border-border bg-subtle p-1 pl-1"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
      >
        <button
          type="button"
          onClick={onPasteImage}
          className="flex size-8 items-center justify-center rounded-xl text-muted-foreground hover:bg-background hover:text-foreground"
        >
          <ImagePlus className="size-4" aria-hidden />
          <span className="sr-only">Paste a screenshot</span>
        </button>
        <label htmlFor="demo-command" className="sr-only">
          Tell CrewDocket what to do
        </label>
        <input
          id="demo-command"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            if (Array.from(e.clipboardData.items).some((i) => i.type.startsWith('image/'))) {
              e.preventDefault()
              onPasteImage()
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault()
          }}
          placeholder="Book Dave Miller for gutters Tue 10am…"
          className="min-w-0 flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          onClick={onVoice}
          className="flex size-8 items-center justify-center rounded-xl text-muted-foreground hover:bg-background hover:text-foreground"
        >
          <Mic className="size-4" aria-hidden />
          <span className="sr-only">Speak a command</span>
        </button>
        <button
          type="submit"
          className="flex size-8 items-center justify-center rounded-xl bg-primary-strong text-primary-foreground transition-colors hover:bg-primary-strong/90"
        >
          <ArrowUp className="size-4" aria-hidden />
          <span className="sr-only">Send</span>
        </button>
      </form>
    </div>
  )
}
