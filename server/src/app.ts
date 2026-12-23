import { requireToken, tokenIsUsable } from "./auth";
import { analyze, ask, requireClaude, suggest, translate } from "./claude";
import { setting, type Deps, type Env } from "./env";
import { AppError } from "./errors";
import { parseAnalyze, parseAsk, parseSpokenLanguage, parseSuggest, parseTranslate, readAudio, readJson } from "./input";
import { LIMITS } from "./limits";
import { isQuiet, speechIsReady, speechToText } from "./stt";
import { countRequest } from "./usage";

/**
 * Any web page may call this server: inside the Even app the page's origin can be
 * "null" or a custom scheme, so checking it would protect nothing. The password does.
 */
const BASE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Retry-After",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const PREFLIGHT_HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

type Endpoint = (request: Request, env: Env, deps: Deps) => Promise<object>;

/** In each: check the input and keys first, then count the request, then spend money. */
const POST: Record<string, Endpoint> = {
  async "/transcribe"(request, env, deps) {
    const language = parseSpokenLanguage(new URL(request.url).searchParams.get("lang"));
    const speech = speechToText(env, deps);
    const pcm = await readAudio(request);
    if (isQuiet(pcm, env)) return { text: "" };
    await countRequest(env, "transcribe", deps.now());
    return speech.transcribe(pcm, language);
  },

  async "/ask"(request, env, deps) {
    const input = parseAsk(await readJson(request, LIMITS.chatBodyBytes), deps.now());
    requireClaude(env);
    await countRequest(env, "ask", deps.now());
    return ask(env, deps, input);
  },

  async "/translate"(request, env, deps) {
    const input = parseTranslate(await readJson(request, LIMITS.chatBodyBytes));
    requireClaude(env);
    await countRequest(env, "translate", deps.now());
    return translate(env, deps, input);
  },

  async "/suggest"(request, env, deps) {
    const input = parseSuggest(await readJson(request, LIMITS.transcriptBodyBytes));
    requireClaude(env);
    await countRequest(env, "suggest", deps.now());
    return suggest(env, deps, input);
  },

  async "/analyze"(request, env, deps) {
    const input = parseAnalyze(await readJson(request, LIMITS.transcriptBodyBytes));
    requireClaude(env);
    await countRequest(env, "analyze", deps.now());
    return analyze(env, deps, input);
  },
};

function health(env: Env) {
  const ready = tokenIsUsable(env) && Boolean(env.USAGE);
  return {
    ok: true,
    features: { ask: ready && Boolean(setting(env.ANTHROPIC_API_KEY)), transcribe: ready && speechIsReady(env) },
  };
}

async function route(request: Request, env: Env, deps: Deps): Promise<object> {
  const path = new URL(request.url).pathname.replace(/(.)\/+$/, "$1");
  const requireMethod = (method: string) => {
    if (request.method !== method) {
      throw new AppError(405, "wrong_method", "NOVA does not work that way.", { Allow: method });
    }
  };

  if (path === "/health") {
    requireMethod("GET");
    return health(env);
  }
  await requireToken(request, env);
  if (path === "/check") {
    requireMethod("GET");
    return { ok: true };
  }
  const endpoint = Object.hasOwn(POST, path) ? POST[path] : undefined;
  if (!endpoint) throw new AppError(404, "not_found", "NOVA has no such feature.");
  requireMethod("POST");
  return endpoint(request, env, deps);
}

/**
 * Phones and networks may drop a request that stays silent for about a minute, and notes
 * from a long lecture take longer. So a slow reply starts early, sends spaces (which JSON
 * ignores) and ends with the real body. Its status is then already 200, even for an error.
 */
async function keepAlive(work: Promise<Response>): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), LIMITS.quietMs); });
  const quick = await Promise.race([work, slow]);
  clearTimeout(timer);
  if (quick) return quick;
  const space = new TextEncoder().encode(" ");
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      out.enqueue(space);
      const beat = setInterval(() => out.enqueue(space), LIMITS.beatMs);
      stop = () => clearInterval(beat);
      const text = await (await work).text(); // answer() never fails
      stop();
      out.enqueue(new TextEncoder().encode(text));
      out.close();
    },
    cancel: () => stop(),
  });
  // no-transform: compressing would hold the spaces back.
  return new Response(body, { headers: { ...BASE_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store, no-transform" } });
}

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...BASE_HEADERS, ...PREFLIGHT_HEADERS } });
  }
  return keepAlive(answer(request, env, deps));
}

async function answer(request: Request, env: Env, deps: Deps): Promise<Response> {
  try {
    return Response.json(await route(request, env, deps), { headers: BASE_HEADERS });
  } catch (error) {
    // Unexpected errors are reported without detail and never logged: their text could
    // contain a question or a transcript.
    const { status, code, message, headers } =
      error instanceof AppError ? error : new AppError(500, "internal", "NOVA had a problem. Please try again.");
    return Response.json({ error: { code, message } }, { status, headers: { ...BASE_HEADERS, ...headers } });
  }
}
