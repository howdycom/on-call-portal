export function PageSkeleton({ note, blocks = [120, 280] }: { note?: string; blocks?: number[] }) {
  return (
    <div role="status">
      <span className="sr-only">Loading</span>
      <div className="page-head">
        <div className="page-title">
          <div className="skeleton" style={{ width: 280, maxWidth: '80%', height: 36 }} />
          {note ? <p>{note}</p> : <div className="skeleton" style={{ width: 200, height: 16, marginTop: 10 }} />}
        </div>
      </div>
      {blocks.map((height, index) => (
        <div key={index} className="skeleton section" style={{ height, borderRadius: 14 }} />
      ))}
    </div>
  )
}
