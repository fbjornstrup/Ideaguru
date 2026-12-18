export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A full page load, not an in-app navigation. Used only when the signed-in
 * person changes, so nothing from the previous session stays in memory.
 */
export function leaveTo(path: string) {
  window.location.assign(path);
}

function goToSignIn() {
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/sign-")) leaveTo("/sign-in");
}

/** Calls our own server. Sends people to sign-in when their session has ended. */
export async function api<T = unknown>(
  path: string,
  options: { method?: string; json?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? (options.json === undefined ? "GET" : "POST"),
    headers: {
      ...(options.json === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.json === undefined ? undefined : JSON.stringify(options.json),
    credentials: "same-origin",
  });
  if (response.status === 401) {
    goToSignIn();
    throw new ApiError(401, "unauthorized", "Please sign in.");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
    throw new ApiError(response.status, body?.error ?? "error", body?.message ?? "Something went wrong.");
  }
  return (await response.json()) as T;
}

/** For SWR: the key is the path. */
export const fetcher = <T,>(path: string) => api<T>(path);
