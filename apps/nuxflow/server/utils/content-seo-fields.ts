import { z } from 'zod'

// Per-item SEO and page fields accepted by both content create and update, so a value typed
// before an item's first save isn't silently stripped by the create route's schema.
export const contentPageFields = {
  // Written straight into <link rel=canonical> and og:url, so only an absolute http(s) URL.
  canonicalUrl: z.union([
    z.literal(''),
    z.string().max(2048).refine((v) => {
      try {
        const u = new URL(v)
        return u.protocol === 'https:' || u.protocol === 'http:'
      }
      catch { return false }
    }, 'Canonical URL must be a full http(s) address'),
  ]).nullish().transform(v => v === '' ? null : v),
  focusKeyword: z.string().max(200).nullish(),
  metaRobots: z.enum(['index,follow', 'noindex,follow', 'noindex,nofollow', 'index,nofollow']).nullish(),
  excerpt: z.string().max(2000).nullish(),
  ogImage: z.string().max(2048).nullish(),
  allowComments: z.boolean().nullable().optional(),
}
