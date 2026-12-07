/** A patient's (or family member's) record page at this clinic. */
export const recordPath = (clinicSlug: string, p: { patientId: string; familyMemberId: string | null }) =>
  `/clinic/${clinicSlug}/patients/${p.patientId}${p.familyMemberId ? `/family/${p.familyMemberId}` : ""}`;
