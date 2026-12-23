import { handle } from "./app";
import type { Env } from "./env";

// The only two Cloudflare-specific pieces are this entry point and the UsageCounter storage.
export { UsageCounter } from "./usage";

export default {
  fetch: (request: Request, env: Env) =>
    handle(request, env, { fetch: (input, init) => fetch(input, init), now: () => new Date() }),
};
