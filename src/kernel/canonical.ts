import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { canonicalJson } from '@merocosm/core/sdk/canonical-json'
export { canonicalJson } from '@merocosm/core/sdk/canonical-json'

export function contentHash(value: Uint8Array | string): string {
  return bytesToHex(sha256(value))
}

export function hashJson(value: unknown): string {
  return contentHash(canonicalJson(value))
}
