import { PageSkeleton } from '../components/skeleton.tsx'

export default function Loading() {
  return <PageSkeleton blocks={[150, 260]} />
}
