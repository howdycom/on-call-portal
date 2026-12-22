import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="empty">
      <h1>There is no page here</h1>
      <p>The address may be wrong.</p>
      <Link className="btn" href="/">
        Go to Home
      </Link>
    </div>
  )
}
