import { UserError } from "./errors.js";

/** Bound the entire request, including reading its response body. */
export async function withFetchTimeout<T>(request: (signal: AbortSignal) => Promise<T>, timeoutMs = 30_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await request(controller.signal);
    if (!controller.signal.aborted) return result;
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
  }
  throw new UserError("Google request timed out", "try again and check your network connection");
}
