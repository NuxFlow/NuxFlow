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
  /** Invited but never signed in. */
  pending: boolean
  /** Set for an invitation not yet accepted. */
  invitationExpiresAt?: string
  /** The invitation's link has run out: Resend gives a fresh one. */
  invitationExpired?: boolean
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
