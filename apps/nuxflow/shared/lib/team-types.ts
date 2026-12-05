// What Admin → Users gets from the server: GET /api/v1/users (the site's people) and what
// inviting or re-sending an invite says about the email. Import-free apart from the role list.
import type { Role } from '@nuxflow/db/roles'

/** How long an invitation (and its emailed link) stays open. */
export const INVITATION_TTL_DAYS = 14

/** Did the email go out? `reason` is shown to the admin when it didn't. */
export type EmailDeliveryOutcome = { sent: true } | { sent: false; reason: string }

/** Someone with a role on the site, or invited to one. */
export interface SiteUser {
  id: string
  name: string
  email: string
  image: string | null
  createdAt: string
  role: Role
  /** When they joined (or were invited to) this site; `createdAt` is the global account's. */
  addedAt: string
  /** Invited and never accepted: no role on the site yet (or, for older rows, never signed in). */
  pending: boolean
  /** Set for an invitation not yet accepted. */
  invitationExpiresAt?: string
  /** The invitation's link has run out: Resend gives a fresh one. */
  invitationExpired?: boolean
  /**
   * Someone who already has a role here (e.g. a member) and has been invited to a higher one
   * they haven't accepted yet. Withdrawn on its own with DELETE /api/v1/users/:id?invitation=1.
   */
  invitation?: { role: Role; expiresAt: string; expired: boolean }
  /** Last time they used this site signed in; null = not since this was recorded. */
  lastActiveAt?: string | null
  /** True when the user has TOTP two-step sign-in enabled. */
  twoFactorEnabled?: boolean
  /** True when the user has at least one passkey registered. */
  hasPasskey?: boolean
}

export interface SiteUsersResponse {
  users: SiteUser[]
}

/** What the /invitation page (an invitation email's decline link) is told. */
export type InvitationLinkResult =
  | { status: 'open'; siteName: string; role: Role }
  | { status: 'declined' | 'gone'; siteName: string }

/** Most addresses one bulk invite takes. */
export const BULK_INVITE_MAX = 20

/** One address from a bulk invite (POST /api/v1/users with `emails`). */
export interface BulkInviteResult {
  email: string
  /** `invited`: an invitation to accept. `added`: had an account, role given. `already`: on the site already. */
  outcome: 'invited' | 'added' | 'already' | 'failed'
  /** Why it failed, for `failed`. */
  message?: string
  emailDelivery?: EmailDeliveryOutcome
}

/**
 * Addresses typed or pasted into the bulk invite box, lower-cased and de-duplicated. Picks
 * out anything shaped like an address, so lines, commas and mail-client forms such as
 * "Jane Smith <jane@example.com>" all work. The server still checks each one properly.
 */
export function parseEmailList(text: string): string[] {
  return [...new Set((text.match(/[^\s<>,;"'()@]+@[^\s<>,;"'()@]+/g) ?? []).map(e => e.toLowerCase()))]
}
