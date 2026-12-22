/** Which physical model answers this request.
 *
 * A pure function because the interesting case -- the fallback -- only happens
 * when a request has already failed, and waiting for a real failure to find out
 * whether the fallback works is not a test.
 */
export interface Pin {
  provider: string;
  primary: string;
  fallback: string;
}

export interface RouteRequest {
  reason?: "user" | "continuation" | "retry" | "direct";
  failed?: { model?: unknown; thinkingLevel?: string } | null;
  previous?: { model?: unknown; thinkingLevel?: string } | null;
  thinkingLevel?: string;
}

/** `find` resolves an id to a physical model, or undefined when it is not
 * registered. Returns the model to dispatch and the level to dispatch it at. */
export function pick<M>(
  pin: Pin,
  request: RouteRequest,
  find: (id: string) => M | undefined,
): { model: M; thinkingLevel: string } {
  const level = request.thinkingLevel ?? "medium";

  // An automatic retry means the request FAILED. Sending it to the same model is
  // the one thing that cannot help when that model is refusing or overloaded, so
  // this is where the fallback earns its place -- and why the fallback is a
  // different generation on purpose.
  if (request.reason === "retry" && request.failed) {
    const alt = find(pin.fallback);
    if (alt) return { model: alt, thinkingLevel: level };
  }

  // A continuation is the same turn carrying on. Staying put keeps the prompt
  // cache and the thinking signatures valid; switching would throw both away.
  if (request.reason === "continuation" && request.previous?.model) {
    return {
      model: request.previous.model as M,
      thinkingLevel: request.previous.thinkingLevel ?? level,
    };
  }

  const model = find(pin.primary) ?? find(pin.fallback);
  if (!model) {
    throw new Error(
      `redcat: neither ${pin.primary} nor ${pin.fallback} is registered for provider ` +
        `${pin.provider}. Declare them in .pi/agent/models.json and run pi with ` +
        `--agent-dir .pi/agent.`,
    );
  }
  return { model, thinkingLevel: level };
}
