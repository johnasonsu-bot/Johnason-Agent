// Test-only wrappers: browser/fetch errors can embed a temporary login URL.
export async function safeEntryNavigation(page, url) {
  try { return await page.goto(url); } catch { throw new Error('Native entry navigation failed'); }
}
export async function safeEntryAuthentication(authenticate, output, origin) {
  try { return await authenticate(output, origin); } catch { throw new Error('Native entry exchange failed'); }
}
export function safeEntryOrigin(value, origin) {
  try { if (new URL(value).origin !== origin) throw new Error(); return value; }
  catch { throw new Error('Native entry origin is invalid'); }
}
