import { setting, type Env } from "./env";
import { AppError } from "./errors";
import { LIMITS } from "./limits";

export function tokenIsUsable(env: Env): boolean {
  return setting(env.NOVA_TOKEN).length >= LIMITS.minTokenChars;
}

export async function requireToken(request: Request, env: Env): Promise<void> {
  if (!tokenIsUsable(env)) {
    throw new AppError(503, "not_set_up", "NOVA server is not set up yet. Add NOVA_TOKEN (20+ characters).");
  }
  const sent = /^Bearer +(\S+) *$/i.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  if (!(await sameSecret(sent, setting(env.NOVA_TOKEN)))) {
    throw new AppError(401, "unauthorized", "Wrong NOVA password. Check it in the app settings.");
  }
}

/** Comparing fixed-length hashes without an early exit reveals neither content nor length. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [x, y] = (
    await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", encoder.encode(s))))
  ).map((hash) => new Uint8Array(hash)) as [Uint8Array, Uint8Array];
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i]! ^ y[i]!;
  return difference === 0;
}
