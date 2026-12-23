import { eq } from 'drizzle-orm';
import { VISIT_TYPE, type VisitType } from '@careconnect/shared-types';
import type { Database } from '../../common/database/database.module';
import { practiceVisitTypes } from '../../common/database/schema';

export interface OfferedVisitType {
  visitType: VisitType;
  fee: number;
  /** Paid in the app when it's booked there (0073). */
  prepay: boolean;
}

/**
 * The visit types a practice offers, in VISIT_TYPE order. None saved (a
 * row from before visit types) means in-clinic only at its one fee.
 */
export async function offeredVisitTypes(
  db: Pick<Database, 'select'>,
  practice: { id: string; consultationFee: string | number },
): Promise<OfferedVisitType[]> {
  const rows = await db
    .select({
      visitType: practiceVisitTypes.visitType,
      fee: practiceVisitTypes.fee,
      prepay: practiceVisitTypes.prepay,
    })
    .from(practiceVisitTypes)
    .where(eq(practiceVisitTypes.practitionerClinicId, practice.id));
  if (rows.length === 0) {
    return [
      {
        visitType: 'in_clinic',
        fee: Number(practice.consultationFee),
        prepay: false,
      },
    ];
  }
  return VISIT_TYPE.flatMap((visitType) => {
    const row = rows.find((r) => r.visitType === visitType);
    return row ? [{ visitType, fee: Number(row.fee), prepay: row.prepay }] : [];
  });
}
