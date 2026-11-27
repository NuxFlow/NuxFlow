/**
 * Shared email-address validation regex — used across both client forms and server
 * validators so they never disagree on whether an address is valid.
 */
export const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/

/** True when `value` is a syntactically plausible email address within RFC 5321's 254-char limit. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 254 && EMAIL_RE.test(trimmed)
}
