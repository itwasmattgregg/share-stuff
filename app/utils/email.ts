/**
 * Canonical form used to store and look up email addresses, so `A@x.com` and
 * `a@x.com` are the same account.
 */
export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}
