import { unstable_rethrow } from "next/navigation";

/** An error that should reach the client as a specific HTTP status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, init?: ResponseInit) {
  return Response.json(data, init);
}

/** Wraps a route handler so thrown errors become clean JSON responses. */
export function route<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (error) {
      // Next.js signals "this route needs a live request" by throwing; let it through.
      unstable_rethrow(error);
      if (error instanceof HttpError) {
        return json({ error: error.code, message: error.message }, { status: error.status });
      }
      console.error("[api] unexpected error", error);
      return json({ error: "server_error", message: "Something went wrong." }, { status: 500 });
    }
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuid(value: string | undefined | null, name = "id"): string {
  if (!value || !UUID.test(value)) throw new HttpError(400, "bad_request", `Invalid ${name}.`);
  return value.toLowerCase();
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "bad_request", "Invalid JSON body.");
  }
}
