/**
 * An error whose message is safe and short enough to show on the glasses.
 * Never put an upstream response, a key, or the user's words in one.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/**
 * Runs an upstream call with a hard deadline. The race matters: even if the call
 * ignores the signal, the person wearing the glasses still gets an answer in time.
 */
export async function withDeadline<T>(
  ms: number,
  onTimeout: () => AppError,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(onTimeout());
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
