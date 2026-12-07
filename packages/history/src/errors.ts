/**
 * Upstream errors (viem, pg) quote the request URL, and our RPC URLs carry a valve.city key in the
 * path (`/rpc/<key>/evm/943`). Never send that text to a client: log a redacted copy and answer with
 * a fixed label.
 */
export const redactSecrets = (text: string): string =>
  text
    .replace(/(\/rpc\/)[^/\s"'?]+/g, '$1***')
    .replace(/vk_[A-Za-z0-9_-]+/g, 'vk_***')
    .replace(/(:\/\/[^:/@\s]+:)[^@\s]+@/g, '$1****@')

/** Logs `error` redacted under `label`, and returns `label` as the client-facing message. */
export const publicError = (label: string, error: unknown): string => {
  console.error(`${label}: ${redactSecrets(error instanceof Error ? error.message : String(error))}`)
  return label
}
