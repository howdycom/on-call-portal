'use client'

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="empty">
      <h1>This page could not load</h1>
      <p>Something failed inside the portal itself. The products are not affected by this.</p>
      <button className="btn" onClick={reset}>
        Try again
      </button>
    </div>
  )
}
