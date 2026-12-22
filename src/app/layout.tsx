import type { Metadata, Viewport } from 'next'
import Link from 'next/link'
import { Suspense, type ReactNode } from 'react'
import { Copilot } from '../components/copilot.tsx'
import { AutoRefresh, TipLayer } from '../components/live.tsx'
import { Nav, ProductSwitch } from '../components/nav.tsx'
import { PRODUCTS } from '../lib/config.ts'
import { hasCopilot } from '../lib/copilot/question.ts'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'On-call Portal', template: '%s · On-call Portal' },
  icons: { icon: '/favicon.svg' },
  robots: { index: false, follow: false },
}

/** Every page is made for its request, also “not found”, because its scripts carry the nonce of that answer. */
export const dynamic = 'force-dynamic'

export const viewport: Viewport = { themeColor: '#f9f8f7', colorScheme: 'light' }

export default function RootLayout({ children }: { children: ReactNode }) {
  const page = (
    <main id="content" className="page">
      {children}
    </main>
  )
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        <header className="header">
          <div className="header-inner">
            <Link href="/" className="brand">
              <img src="/favicon.svg" alt="" width={24} height={24} />
              <span>On-call Portal</span>
            </Link>
            <Suspense>
              <Nav />
              <ProductSwitch products={PRODUCTS.map(({ id, name }) => ({ id, name }))} />
            </Suspense>
          </div>
        </header>
        {hasCopilot() ? <Copilot>{page}</Copilot> : page}
        <AutoRefresh />
        <TipLayer />
      </body>
    </html>
  )
}
