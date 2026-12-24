import { PageSkeleton } from '../../../components/skeleton.tsx'

export default function Loading() {
  return (
    <PageSkeleton note="The first load reads four weeks of pull requests and can take about a minute." blocks={[220, 200, 320]} />
  )
}
