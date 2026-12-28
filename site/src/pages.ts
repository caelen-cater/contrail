// The pages for reading, besides the landing page: where each lives and what other sites show of it.

export interface Page {
  /** Its address, without the stroke in front. */
  slug: string
  title: string
  description: string
  /** A page that explains the word "relay" and then uses it. */
  technical?: boolean
}

export const PAGES: readonly Page[] = [
  {
    slug: 'apps',
    title: 'Apps and displays. Contrail',
    description: 'What there is to send from and to show things on, how far each part is, and how to build it from source today.',
  },
  {
    slug: 'self-host',
    title: 'Run your own. Contrail',
    description: 'What the service in the middle does and does not know, and how to run one yourself with Docker or on Cloudflare.',
    technical: true,
  },
  {
    slug: 'developers',
    title: 'Developers. Contrail',
    description: 'A button and a JavaScript library for your own pages, the protocol, its tests, and the core that every app shares.',
    technical: true,
  },
  {
    slug: 'privacy',
    title: 'Privacy. Contrail',
    description: 'What the service in the middle learns and keeps, what a display asks of others, and what stays on your own devices.',
  },
  {
    slug: 'status',
    title: 'Status. Contrail',
    description: 'Whether the Contrail service answers right now, asked from your own browser, and what to do when it does not.',
  },
]
