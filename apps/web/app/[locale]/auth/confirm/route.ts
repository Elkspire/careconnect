import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const TYPES: readonly EmailOtpType[] = ["email", "signup", "invite", "recovery", "email_change"];

/**
 * Where Supabase's emails link to (supabase/templates/*.html): confirming a
 * sign-up, accepting a clinic's invite, resetting a password. Verifies the
 * one-time token on the server, which signs the person in (session
 * cookies), then goes on to `next`: the app, or /set-password.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = TYPES.find((t) => t === searchParams.get("type"));
  // Only somewhere on this site.
  const nextParam = searchParams.get("next") ?? "/post-login";
  const next = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/post-login";

  if (tokenHash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }
  // Used already, expired, or mangled by a mail client.
  return NextResponse.redirect(`${origin}/login?reason=link-expired`);
}
