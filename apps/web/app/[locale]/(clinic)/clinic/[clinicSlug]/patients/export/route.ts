import type { NextRequest } from "next/server";
import { patientListQuerySchema } from "@careconnect/validation";
import { exportClinicPatients } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";

/**
 * The patients list as CSV, with the filters on the page. The API checks
 * "Export data" (the owner's) and puts the export on the audit trail before
 * sending the file.
 */
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/[locale]/clinic/[clinicSlug]/patients/export">,
) {
  const { clinicSlug } = await ctx.params;
  const staff = await resolveClinicStaffBySlug(clinicSlug);
  if (!staff || !can(staff, "exportData")) {
    return new Response("Not allowed", { status: 403 });
  }
  const filters = patientListQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!filters.success) {
    return new Response("Bad filters", { status: 400 });
  }
  const res = await exportClinicPatients(staff.clinicId, filters.data);
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "text/csv; charset=utf-8",
      "Content-Disposition": res.headers.get("content-disposition") ?? 'attachment; filename="patients.csv"',
      "Cache-Control": "no-store",
    },
  });
}
