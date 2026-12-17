import type { JobStatus } from './lib/types'

const LABEL: Record<JobStatus, string> = {
  scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed', skipped: 'Skipped', postponed: 'Postponed',
}
export const StatusTag = ({ status }: { status: JobStatus }) => <span className={`tag st-${status}`}>{LABEL[status]}</span>
