import { PageSkeleton } from '../../../components/skeleton.tsx'

export default function Loading() {
  return (
    <PageSkeleton note="The first load reads eight weeks of pull requests and can take about a minute." blocks={[420, 260, 320]} />
  )
}
