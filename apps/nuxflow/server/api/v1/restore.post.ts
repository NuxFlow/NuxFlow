import { defineEventHandler, getHeader, readMultipartFormData, readRawBody } from 'h3'
import type { H3Event } from 'h3'
import { z } from 'zod'
import { mediaFolderResolver } from '../../utils/backup-restore/restore-media-folders'
import { eq } from 'drizzle-orm'
import { requireRole } from '../../utils/permissions'
import { applyBackup, parseBackupJson, rewriteImageUrls } from '../../utils/backup'
import type { NuxFlowBackup, RestoreOptions } from '../../utils/backup'
import { assertContentLength } from '../../utils/validate'
import { getActiveProvider, providerForFile } from '../../utils/media-providers/index'
import { isSiteStorageKey } from '../../utils/media-providers/storage-delete'
import { checkPlanLimit } from '../../utils/hosting-plans'
import { noteLimit } from '../../utils/backup-restore/plan-limits'
import { media } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { useDb } from '../../utils/db'
import { memoryZipSource, openZip, r2ZipSource } from '../../utils/backup-restore/zip-reader'
import type { ZipReader, ZipSource } from '../../utils/backup-restore/zip-reader'
import { isHttpError } from '../../utils/errors'
import { purgeAllPublicPages } from '../../utils/edge-cache'
import { getCfBindings, waitUntil } from '../../utils/cf-env'
import { isRawRestoreType, RESTORE_SIZE_HEADER, RESTORE_UPLOAD_HEADER, stagedRestoreKey } from '../../utils/restore-staging'
import { writeAuditLog } from '../../utils/audit'
import { rateLimit } from '../../utils/rate-limit'
import { requireSiteId } from '../../utils/site-context'
import { isSettingGroupId } from '../../../shared/lib/setting-groups'

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024 // 100 MB

const querySchema = z.object({
  what: z.string().default('content,taxonomies,menus,forms,settings,site,redirects'),
  conflictMode: z.enum(['skip', 'overwrite', 'archive']).default('skip'),
  // Settings get their own choice: replacing the site's look shouldn't mean overwriting its
  // pages too. Unset = follow conflictMode, as before.
  settingsMode: z.enum(['keep', 'replace']).optional(),
  // Comma-separated setting groups (shared/lib/setting-groups.ts). Unset = all.
  settingsGroups: z.string().max(200).optional(),
})

// A .zip always starts with a "PK" local-file-header signature; anything else uploaded
// here is treated as a raw backup.json (the "content only" option the Restore UI offers
// alongside .zip — no bundled media, images keep pointing at their original site).
function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4B
}

// Camera details and focal point — only when the backup has them (older backups don't), so
// an overwrite never blanks what an existing row already holds.
function mediaDetails(item: NuxFlowBackup['media'][number]) {
  return {
    ...(item.metadata !== undefined ? { metadata: item.metadata ?? undefined } : {}),
    ...(item.focalX !== undefined ? { focalX: item.focalX } : {}),
    ...(item.focalY !== undefined ? { focalY: item.focalY } : {}),
  }
}

/** Kept low: a restore can create accounts and send a set-password email to each. */
const RESTORES_PER_HOUR = 5

export default defineEventHandler(async (event) => {
  // A restore can provision accounts and send set-password emails for every user it
  // names (up to MAX_BACKUP_USERS) — bound how often that can be repeated.
  const quota = await rateLimit(event, { limit: RESTORES_PER_HOUR, windowMs: 60 * 60_000, keyPrefix: 'restore' })
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const query = await parseQuery(event, querySchema)

  const what = query.what.split(',').filter(
    (w): w is RestoreOptions['what'][number] =>
      ['content', 'taxonomies', 'menus', 'forms', 'settings', 'site', 'themes', 'plugins', 'users', 'membershipTiers', 'redirects'].includes(w),
  )

  assertContentLength(event, MAX_UPLOAD_BYTES + 1024 * 1024, 'Backup file exceeds 100 MB limit')
  const upload = await receiveUpload(event)
  try {
    const outcome = await restoreFrom(event, { userId, siteId, db, query, what }, upload.source)
    // So the Restore tab can say how many tries are left this hour (QA GAP-022).
    return { ...outcome, restoresLeft: quota?.remaining ?? null }
  } finally {
    await upload.cleanup()
  }
})

interface RestoreContext {
  userId: string
  siteId: string
  db: ReturnType<typeof useDb>
  query: z.infer<typeof querySchema>
  what: RestoreOptions['what']
}

async function restoreFrom(event: H3Event, { userId, siteId, db, query, what }: RestoreContext, source: ZipSource) {
  let backup: NuxFlowBackup
  // Reads one zip entry on demand, by range, from wherever the upload is kept (QA
  // BUG-054). Stays a no-op for a raw .json upload — every backup.media entry then has no
  // matching zip entry below, so the media re-upload loop naturally skips all of them
  // (content-only: images keep referencing their original site's URLs).
  let readZipEntry: (path: string) => Promise<Uint8Array | undefined> = async () => undefined

  const head = await source.read(0, Math.min(source.size, 2))
  if (looksLikeZip(head)) {
    let zip: ZipReader
    try {
      // Checks the archive for Zip Slip (path traversal) and Zip Bomb (uncompressed size).
      zip = await openZip(source, MAX_UPLOAD_BYTES)
    } catch (e: unknown) {
      if (isHttpError(e)) throw e
      throw badRequest('Invalid zip file — upload a NuxFlow .zip or .json backup')
    }
    readZipEntry = path => zip.read(path)

    let backupFile: Uint8Array | undefined
    try {
      backupFile = await readZipEntry('backup.json')
    } catch (e: unknown) {
      if (isHttpError(e)) throw e
      throw badRequest('Invalid zip file — upload a NuxFlow .zip or .json backup')
    }
    if (!backupFile) {
      if (zip.has('theme.css') || zip.has('demo.json')) {
        throw badRequest('This looks like a NuxFlow theme bundle, not a site backup — upload it under Admin → Themes instead.')
      }
      throw badRequest('backup.json not found in zip')
    }

    backup = parseBackupJson(new TextDecoder().decode(backupFile))
  } else {
    // Not a zip: it has to be a backup.json. Anything else (a renamed file, a broken
    // download) says what was expected rather than "not valid JSON".
    const text = new TextDecoder().decode(await source.read(0, source.size))
    if (!/^\s*\{/.test(text)) {
      throw badRequest('This file isn\'t a NuxFlow backup. Upload the .zip (or backup .json) that Backup → Download made.')
    }
    backup = parseBackupJson(text)
  }

  const mediaResult = { uploaded: 0, skipped: 0 }
  let storageFull = false

  // Re-upload bundled images to the active media provider. A backup with media needs
  // file storage: 409 storage_required before anything is restored.
  if (backup.media?.length && what.includes('content')) {
    const provider = await getActiveProvider(event)
    const urlMap = new Map<string, string>()

    // Dedup against media already on this site, keyed by (originalName, size) — the
    // closest thing to a content identity available without hashing file bytes.
    // Without this, restoring the same backup twice (a common disaster-recovery
    // drill, or retrying a restore that failed partway through downstream in
    // applyBackup()) silently duplicated every media item on every run, regardless of
    // conflictMode. 'skip'/'archive' leave the existing row alone (matching how every
    // other conflictMode==='archive' section in this file behaves — see the themes/
    // dynamicPlugins comments); 'overwrite' replaces the stored file and updates it.
    const existingMediaRows = await db.query.media.findMany({
      where: eq(media.siteId, siteId),
      columns: { id: true, originalName: true, size: true, url: true, storageKey: true },
    })
    const existingByIdentity = new Map(
      existingMediaRows.map(m => [`${m.originalName}::${m.size}`, m]),
    )
    // Library folders travel as a path of names (their ids are new here).
    const folderFor = await mediaFolderResolver(db, siteId)

    for (const item of backup.media) {
      const identityKey = `${item.originalName}::${item.size}`
      const existing = existingByIdentity.get(identityKey)

      if (existing && query.conflictMode !== 'overwrite') {
        // Already present on this site — point restored content at the existing row's
        // URL instead of re-uploading/re-inserting a duplicate.
        urlMap.set(item.url, existing.url)
        mediaResult.skipped++
        continue
      }

      const zipPath = item.zipPath
      if (!zipPath) {
        mediaResult.skipped++
        continue
      }
      if (zipPath.includes('..') || zipPath.startsWith('/') || zipPath.startsWith('\\')) {
        throw badRequest(`Invalid zipPath in backup metadata: ${zipPath}. Directory traversal is forbidden.`)
      }
      try {
        const imageData = await readZipEntry(zipPath)
        if (!imageData) {
          mediaResult.skipped++
          continue
        }
        const ext = item.originalName.split('.').pop() ?? 'bin'
        const storageKey = `${siteId}/${ulid()}.${ext}`
        const imageFile = new File([imageData as Uint8Array<ArrayBuffer>], item.originalName, { type: item.mimeType })
        if (!(await checkPlanLimit(db, siteId, 'storage', imageFile.size)).allowed) {
          storageFull = true
          mediaResult.skipped++
          continue
        }
        const target = await providerForFile(event, provider, { type: item.mimeType, size: imageFile.size })
        const { url } = await target.upload(imageFile, storageKey, siteId)

        urlMap.set(item.url, url)
        mediaResult.uploaded++

        const values = {
          siteId,
          uploadedBy: userId,
          filename: storageKey,
          originalName: item.originalName,
          mimeType: item.mimeType,
          size: imageFile.size,
          width: item.width ?? undefined,
          height: item.height ?? undefined,
          url,
          storageProvider: target.name as 'cloudflare' | 'r2',
          storageKey,
          altText: item.altText ?? undefined,
          caption: item.caption ?? undefined,
          ...mediaDetails(item),
          folderId: await folderFor(item.folderPath),
        }
        if (existing) {
          await db.update(media).set(values).where(eq(media.id, existing.id))
          if (existing.storageKey && isSiteStorageKey(siteId, existing.storageKey)) {
            await target.delete(existing.storageKey).catch(() => {})
          }
        } else {
          await db.insert(media).values({ id: ulid(), ...values })
        }
      } catch (e) {
        // A corrupt zip entry, provider timeout, or malformed image would
        // otherwise look identical to an intentional skip in the response.
        console.error(`[restore] Failed to restore media item "${item.originalName}" (zipPath: ${item.zipPath}):`, e)
        mediaResult.skipped++
      }
    }

    if (urlMap.size > 0) {
      backup = rewriteImageUrls(backup, urlMap)
    }
  }

  const settingsGroups = query.settingsGroups === undefined
    ? undefined
    : query.settingsGroups.split(',').filter(isSettingGroupId)
  const result = await applyBackup(event, siteId, backup, {
    what,
    conflictMode: query.conflictMode,
    settingsMode: query.settingsMode,
    settingsGroups,
    readFile: readZipEntry,
    // Items whose author isn't on this site's team stay editable by whoever restored them.
    authorId: userId,
  })

  // Restored content, settings (SEO, appearance) and redirects all feed cached pages,
  // sitemaps, robots.txt and llms.txt — clear them now rather than serve pre-restore
  // copies for up to an hour. Backgrounded, same as a settings save.
  waitUntil(event, purgeAllPublicPages(event, siteId).catch((err) => {
    console.error('[restore] Failed to purge page cache after restore:', err)
  }))

  await writeAuditLog(event, userId, {
    action: 'restore',
    resource: 'site',
    resourceId: siteId,
    after: { what, conflictMode: query.conflictMode, result, media: mediaResult },
  })

  if (storageFull) noteLimit(result, 'storage')
  return { success: true, result, media: mediaResult }
}

/**
 * Takes the uploaded backup. The Restore tab sends the file as the raw request body, which
 * the Worker entry streams into R2 before Nitro buffers it (server/utils/restore-staging.ts);
 * it's read back here by range. Without R2 the raw body is one buffer. A multipart form
 * (older clients, the API) still works, the way it always did.
 */
async function receiveUpload(event: H3Event): Promise<{ source: ZipSource; cleanup: () => Promise<void> }> {
  const none = async () => {}
  if (!isRawRestoreType(getHeader(event, 'content-type'))) {
    const formData = await readMultipartFormData(event)
    const file = formData?.find(f => f.name === 'file')
    if (!file) throw badRequest('No file uploaded')
    if (file.data.byteLength > MAX_UPLOAD_BYTES) {
      throw httpError({ status: 413, message: 'Backup file exceeds 100 MB limit' })
    }
    return { source: memoryZipSource(file.data), cleanup: none }
  }

  const stagedKey = stagedRestoreKey(getHeader(event, RESTORE_UPLOAD_HEADER))
  const bucket = getCfBindings(event).r2
  if (stagedKey && bucket) {
    const size = Number(getHeader(event, RESTORE_SIZE_HEADER))
    if (!Number.isFinite(size) || size <= 0) throw badRequest('No file uploaded')
    return {
      source: r2ZipSource(bucket, stagedKey, size),
      cleanup: () => bucket.delete(stagedKey).catch(() => {}),
    }
  }

  const raw = await readRawBody(event, false)
  if (!raw?.byteLength) throw badRequest('No file uploaded')
  if (raw.byteLength > MAX_UPLOAD_BYTES) throw httpError({ status: 413, message: 'Backup file exceeds 100 MB limit' })
  return { source: memoryZipSource(raw), cleanup: none }
}
