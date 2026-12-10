import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import { clinicStaff, practitioners } from './schema';

/**
 * Who a user id is, as this branch knows them: their practitioner name, or
 * the name given when they were invited. For a query that also joins other
 * tables (Drizzle leaves the table off columns in a single-table select).
 */
export const staffNameAt = (
  clinicId: string,
  userId: AnyColumn,
): SQL<string | null> =>
  sql<string | null>`coalesce(
    (select ${practitioners.fullName} from ${practitioners} where ${practitioners.id} = ${userId}),
    (select ${clinicStaff.fullName} from ${clinicStaff} where ${clinicStaff.userId} = ${userId} and ${clinicStaff.clinicId} = ${clinicId} limit 1)
  )`;
