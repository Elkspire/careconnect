import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe, type MeResponse } from "@/lib/api/me";
import { staffHome } from "@/lib/staff-access";

type ClinicStaffRow = MeResponse["clinicStaff"][number];

/**
 * Role-aware post-auth redirect. The login page's three cards each map to
 * one kind of account, and the card picked decides where you land — even
 * for an account that holds more than one role (e.g. a receptionist who is
 * also a patient somewhere):
 *
 *   roleHint=staff        → the clinic where you're an active receptionist
 *   roleHint=practitioner → the clinic where you're owner / junior doctor,
 *                           or practitioner onboarding if you have no clinic
 *   roleHint=patient      → the patient dashboard
 *
 * The login page already rejects a card the number doesn't hold (see
 * AuthService.checkRoleEligibility), so the hint is trustworthy here. With
 * no hint — a deep link's `next`, or a session that skipped the cards — it
 * falls back to the account's "most senior" role: a clinic where they're
 * a doctor (owner, doctor, junior doctor), then one where they're other
 * staff (receptionist, nurse, billing), then patient, then onboarding for a brand-new
 * account.
 */
export default async function PostLoginPage(props: PageProps<"/[locale]/post-login">) {
  const sp = await props.searchParams;
  const me = await getMe();
  // The card picked at sign-in, else the one picked at sign-up (stored on
  // the account, since confirming the email comes back without it).
  const signupRole = await createClient()
    .then((supabase) => supabase.auth.getUser())
    .then(({ data }) => data.user?.user_metadata?.signup_role as string | undefined)
    .catch(() => undefined);
  const roleHint = typeof sp.roleHint === "string" ? sp.roleHint : signupRole;

  const active = me.clinicStaff.filter((s) => s.status === "active");
  // Most senior first, so a doctor who owns a clinic and also helps out at
  // another lands on their own.
  const firstWithRole = (...roles: string[]) =>
    roles.map((r) => active.find((s) => s.role === r)).find(Boolean);
  const doctorClinic = firstWithRole("owner", "doctor", "junior_doctor");
  const receptionistClinic = firstWithRole("receptionist", "nurse", "billing");

  const toClinic = (s: ClinicStaffRow) => redirect(staffHome(s));

  // A platform admin who is nothing else (no clinic, no patient or
  // practitioner profile) has one place to go, whichever card they picked.
  if (me.isPlatformAdmin && !me.patient && !me.practitioner && active.length === 0) {
    redirect("/admin/practitioners");
  }

  if (roleHint === "staff" && receptionistClinic) {
    toClinic(receptionistClinic);
  }
  if (roleHint === "practitioner") {
    if (doctorClinic) {
      toClinic(doctorClinic);
    }
    // A practitioner with no clinic yet (clinic creation didn't finish), or
    // a brand-new account registering as one.
    redirect(`/onboarding/practitioner`);
  }
  if (roleHint === "patient") {
    redirect(`/patient`);
  }

  if (doctorClinic) {
    toClinic(doctorClinic);
  }
  if (me.practitioner) {
    redirect(`/onboarding/practitioner`);
  }
  if (receptionistClinic) {
    toClinic(receptionistClinic);
  }
  if (me.patient) {
    redirect(`/patient`);
  }
  // Brand new account, nothing decided yet, and no card picked.
  redirect(`/onboarding`);
}
