import type { Status } from '@/api/types'

export function draftStatusFixture(): Status<'drafts'> {
  const day = { t: '2026-11-20T00:00:00.000Z' }
  return {
    notices: [],
    sections: {
      drafts: {
        bucket: 'day',
        counts: {
          pending: 0,
          processing: 0,
          queued_human: 0,
          attention: 0,
          oldest_wait_minutes: null
        },
        series: [
          {
            ...day,
            submitted: null,
            approved: null,
            rejected: null,
            merged: null
          }
        ]
      }
    }
  }
}
