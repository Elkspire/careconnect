import type { Request } from 'express';

/** Headers the web app's server sets with its visitor's address and browser. */
export const CLIENT_IP_HEADER = 'x-client-ip';
export const CLIENT_USER_AGENT_HEADER = 'x-client-user-agent';

export interface RequestOrigin {
  ipAddress?: string;
  userAgent?: string;
}

const header = (value: string | string[] | undefined): string | undefined =>
  (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
/** X-Forwarded-For lists every hop; the first is the client. */
const firstHop = (value: string | string[] | undefined): string | undefined =>
  header(value)?.split(',')[0]?.trim() || undefined;

/**
 * Where a request came from, for the audit trail. The web app calls the API
 * from its own server, so it passes on its visitor's IP and user agent in
 * the headers above; anything else (a mobile app, a script) is described by
 * its own connection. As reported by the caller: good for "which computer
 * was this", not proof.
 */
export function requestOrigin(request: Request): RequestOrigin {
  const headers = request.headers ?? {};
  return {
    ipAddress:
      header(headers[CLIENT_IP_HEADER]) ??
      firstHop(headers['x-forwarded-for']) ??
      request.ip,
    userAgent:
      header(headers[CLIENT_USER_AGENT_HEADER]) ??
      header(headers['user-agent']),
  };
}
