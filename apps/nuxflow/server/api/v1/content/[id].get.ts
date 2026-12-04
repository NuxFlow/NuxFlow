import { defineEventHandler, getRouterParam } from 'h3'
import { useDb } from '../../../utils/db'
import { requireAuth, canEditContentItem, roleAtLeast } from '../../../utils/permissions'
import { canWriteInternalNote, internalNoteForEditor } from '../../../utils/content-internal-note'
import { getContentItemOrThrow } from '../../../utils/content-queries'
import { contentItems, contentTypes, userSiteRoles, users } from '@nuxflow/db/schema'
import { and, asc, eq, inArray, ne, or } from 'drizzle-orm'
import { getContentTermIds } from '../../../utils/taxonomy'
import { settingsForEditor } from '../../../utils/page-password'
import { requireSiteId } from '../../../utils/site-context'
import { loadProduct, productForEditor } from '../../../utils/products'
import { getShopSettings } from '../../../utils/shop'
import { itemPublicPath } from '../../../utils/public-page'
import { getContentDraftForEditor } from '../../../utils/content-drafts'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const item = await getContentItemOrThrow(db, siteId, id, 'Not found')

  const canReassignAuthor = roleAtLeast(role, 'editor')
  const [type, termIds, product, publicPath, languages, authors, draft] = await Promise.all([
    db.query.contentTypes.findFirst({
      where: and(eq(contentTypes.id, item.typeId), eq(contentTypes.siteId, siteId)),
      columns: { hasComments: true, slug: true },
    }),
    getContentTermIds(db, id),
    loadProduct(db, siteId, id),
    // Where it's served: `/` for the homepage, /{locale}/{original slug} for a translation.
    itemPublicPath(db, siteId, item),
    // Its other language versions: an original's translations, or a translation's original
    // plus its siblings (the editor's Languages card).
    db.query.contentItems.findMany({
      where: and(
        eq(contentItems.siteId, siteId),
        item.sourceItemId
          ? or(eq(contentItems.id, item.sourceItemId), and(eq(contentItems.sourceItemId, item.sourceItemId), ne(contentItems.id, item.id)))
          : eq(contentItems.sourceItemId, item.id),
      ),
      columns: { id: true, title: true, locale: true, status: true, sourceItemId: true },
      limit: 50,
    }),
    canReassignAuthor
      ? db.select({ id: users.id, name: users.name })
          .from(userSiteRoles)
          .innerJoin(users, eq(users.id, userSiteRoles.userId))
          .where(and(
            eq(userSiteRoles.siteId, siteId),
            inArray(userSiteRoles.role, ['author', 'editor', 'admin', 'super_admin']),
          ))
          .orderBy(asc(users.name))
      : Promise.resolve(undefined),
    // The working copy of a live page (content-drafts.ts): what the editor shows instead of
    // the live fields, with who saved it and when.
    item.status === 'published' ? getContentDraftForEditor(db, siteId, id) : Promise.resolve(null),
  ])
  const shop = product.product || type?.slug === 'product' ? await getShopSettings(event) : null

  // Only callers who may edit this item can view or rotate its draft preview token.
  const { previewToken, previewTokenExpiresAt, internalNote: _note, internalNoteBy: _noteBy, internalNoteAt: _noteAt, ...safeItem } = item
  // Nothing in the Trash is edited: it has to be restored first (PATCH refuses with 409 'trashed').
  const trashed = item.status === 'trashed'
  const canEdit = !trashed && canEditContentItem(role, userId, item)
  const includePreview = canEdit

  // Lets the editor show a read-only notice up front instead of failing on save —
  // PATCH enforces the same rule (canEditContentItem) server-side.
  return {
    ...safeItem,
    ...(includePreview ? { previewToken, previewTokenExpiresAt } : {}),
    // The page password's hash never leaves the server; the editor only needs to know one is set.
    settings: settingsForEditor(item.settings as Record<string, unknown> | null),
    typeHasComments: type?.hasComments ?? false,
    typeSlug: type?.slug ?? 'page',
    termIds,
    // A product's options and variants; null for anything else, and for a translation.
    product: productForEditor(product),
    // The shop's currency, which every product price is in.
    shopCurrency: shop?.currency ?? null,
    canEdit,
    // Restoring is editor+ (PATCH `restore`).
    canRestore: trashed && roleAtLeast(role, 'editor'),
    publicPath,
    languages: languages.map(l => ({ id: l.id, title: l.title, locale: l.locale, status: l.status, isOriginal: !l.sourceItemId })),
    ...(authors ? { authors } : {}),
    // Only people who may edit see someone's unpublished work in progress.
    draft: canEdit ? draft : null,
    // The team's internal note, and whether this person may change it.
    internalNote: await internalNoteForEditor(db, item),
    canNote: canWriteInternalNote(role, userId, item),
  }
})
