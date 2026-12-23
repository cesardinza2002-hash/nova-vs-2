/** The real Worker, with a stand-in for Workers AI, which only exists on Cloudflare's own network. */
import type { Env } from "../src/env";
import worker from "../src/index";
import { whisperReply } from "./http-fixtures";

export { UsageCounter } from "../src/index";

const AI: NonNullable<Env["AI"]> = {
  run: async (_model, input) => whisperReply(`Heard ${atob(input.audio as string).length} bytes.`),
};

export default { fetch: (request: Request, env: Env) => worker.fetch(request, { ...env, AI }) };
