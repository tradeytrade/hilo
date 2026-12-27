import { RunnerRequestError } from "./client-error";
import { readSession } from "./session";

export { RunnerRequestError };

/** Calls the runner with this tab's session. Throws RunnerRequestError with the runner's own message. */
export async function runnerFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const session = readSession();
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers: {
        ...(session === undefined ? {} : { authorization: `Bearer ${session}` }),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new RunnerRequestError(0, "The runner is not reachable.");
  }
  const text = await response.text();
  let json: unknown;
  try {
    json = text === "" ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    const message =
      typeof json === "object" && json !== null && "error" in json && typeof json.error === "string"
        ? json.error
        : `The runner answered HTTP ${String(response.status)}.`;
    throw new RunnerRequestError(response.status, message);
  }
  return json as T;
}
