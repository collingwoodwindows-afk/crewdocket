import Image from 'next/image'
import Link from 'next/link'

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4">
      <Image src="/crewdocket-mark.svg" alt="" width={30} height={30} />
      <span className="text-base font-semibold tracking-[-0.03em]">
        Crew<span className="text-primary-strong">Docket</span>
      </span>
    </Link>
  )
}
