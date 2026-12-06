/** The element id of each Now section, which its count under the title links to. */
export const NOW_SECTION = {
  asked: 'now-section-asked-of-you',
  shipped: 'now-section-shipped',
  inWork: 'now-section-in-work',
  stale: 'now-section-stale-claims',
} as const

export type NowSectionKey = keyof typeof NOW_SECTION
