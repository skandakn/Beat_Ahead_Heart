/**
 * Shared short-lived circuit breaker when Sarvam API returns 402 (insufficient_quota_error).
 * Prevents redundant 400-1000ms failed network roundtrips per turn/chunk while automatically
 * re-probing after the cooldown expires in case credits were topped up.
 */
const DEFAULT_COOLDOWN_MS = 20_000;
const quotaCooldownByKey = new Map<string, number>();

function keyFingerprint(apiKey: string): string {
  return apiKey.slice(-12);
}

export function isSarvamQuotaCoolingDown(apiKey: string): boolean {
  if (!apiKey) return false;
  const until = quotaCooldownByKey.get(keyFingerprint(apiKey));
  if (!until) return false;
  if (Date.now() < until) return true;
  quotaCooldownByKey.delete(keyFingerprint(apiKey));
  return false;
}

export function markSarvamQuotaCooldown(
  apiKey: string,
  cooldownMs: number = DEFAULT_COOLDOWN_MS
): void {
  if (!apiKey) return;
  quotaCooldownByKey.set(keyFingerprint(apiKey), Date.now() + cooldownMs);
}

export function clearSarvamQuotaCooldown(): void {
  quotaCooldownByKey.clear();
}
