import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEVICE_TOKEN_HEADER, SCREEN_LOCKED, SECOND_STEP_REQUIRED } from "@careconnect/shared-types";
import { createClient } from "@/lib/supabase/server";
import { apiFetch } from "./config";

/** httpOnly cookie holding this device's token once it passed the second sign-in step. */
export const DEVICE_COOKIE = "cc-device";

/**
 * What the API records about where a request came from: this app calls it
 * from the server, so it passes on its visitor's address and browser, and
 * the device's second-step token if it has one.
 */
async function visitorHeaders(): Promise<Record<string, string>> {
  try {
    const [h, c] = await Promise.all([headers(), cookies()]);
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "";
    const device = c.get(DEVICE_COOKIE)?.value;
    return {
      ...(ip ? { "x-client-ip": ip } : {}),
      ...(h.get("user-agent") ? { "x-client-user-agent": h.get("user-agent")! } : {}),
      ...(device ? { [DEVICE_TOKEN_HEADER]: device } : {}),
    };
  } catch {
    // Outside a request (build time): nothing to pass on.
    return {};
  }
}

export class UnauthenticatedError extends Error {
  constructor() {
    super("Not authenticated");
  }
}

/** A response the API refused or failed, with the machine-readable `code` if it sent one. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The parsed response, or {} if it wasn't a JSON object. */
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }

  get code(): unknown {
    return this.body.code;
  }
}

function parseErrorBody(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Server-only — attaches the current Supabase session's access token to a NestJS API call. */
export async function authedFetch(path: string, init?: RequestInit): Promise<Response> {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    throw new UnauthenticatedError();
  }

  // FormData bodies (vault uploads) must NOT get an explicit Content-Type —
  // fetch sets the multipart boundary itself only when it's left unset.
  const isFormData = init?.body instanceof FormData;

  const res = await apiFetch(path, {
    ...init,
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...(await visitorHeaders()),
      ...init?.headers,
      Authorization: `Bearer ${session.access_token}`,
    },
    cache: "no-store",
  });
  // The clinic asks for an authenticator code on new devices and this one
  // hasn't given it: whatever page asked, verify the device first.
  if (res.status === 403) {
    const body = parseErrorBody(await res.clone().text());
    if (body.code === SECOND_STEP_REQUIRED) {
      redirect("/verify-device");
    }
  }
  // This session's screen is locked (the front desk's PIN lock): whatever
  // page asked, show the PIN pad.
  if (res.status === 423) {
    const body = parseErrorBody(await res.clone().text());
    if (body.code === SCREEN_LOCKED) {
      redirect("/lock");
    }
  }
  return res;
}

export async function parseJsonOrThrow<T>(res: Response, context: string): Promise<T> {
  if (!res.ok) {
    const body = await res.text();
    throw new ApiError(`${context} failed: ${res.status} ${body}`, res.status, parseErrorBody(body));
  }
  const text = await res.text();
  // Confirmed root cause of a real page crash (patient vault page):
  // Nest sends a genuinely empty body -- not the JSON literal "null" -- for
  // a handler that returns null or undefined (see MedicalSummaryService.get,
  // "null, not 404, an unset summary is a normal empty state"). Every
  // caller of an endpoint with that shape already types its return as
  // `T | null`, so treating "no body" as `null` matches what they expect
  // instead of failing to parse it as JSON at all.
  if (text === "") {
    return null as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    // Reading as text first (rather than res.json()) means a genuinely
    // malformed response says which endpoint and what it actually returned,
    // instead of a native SyntaxError with a stack trace pointing at
    // JSON.parse itself and nothing about which of several parallel calls
    // it was.
    throw new Error(
      `${context}: response was not valid JSON (status ${res.status}, body: ${JSON.stringify(text)})`,
    );
  }
}
