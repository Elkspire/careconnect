import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  MAX_SAVED_SEARCHES,
  patientListQuerySchema,
  type SavePatientSearchInput,
} from '@careconnect/validation';
import { and, asc, count, eq } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { savedPatientSearches } from '../../common/database/schema';

/** The Patients page's saved searches: each person's own, at one branch. */
@Injectable()
export class SavedSearchesService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async list(clinicId: string, userId: string) {
    const rows = await this.db
      .select({
        id: savedPatientSearches.id,
        name: savedPatientSearches.name,
        query: savedPatientSearches.query,
        createdAt: savedPatientSearches.createdAt,
      })
      .from(savedPatientSearches)
      .where(this.mine(clinicId, userId))
      .orderBy(asc(savedPatientSearches.name));
    // Filters the app no longer knows are dropped rather than failing.
    return rows.map((row) => ({
      ...row,
      query: patientListQuerySchema.catch({}).parse(row.query),
    }));
  }

  async save(clinicId: string, userId: string, input: SavePatientSearchInput) {
    const [{ saved }] = (await this.db
      .select({ saved: count() })
      .from(savedPatientSearches)
      .where(this.mine(clinicId, userId))) as [{ saved: number }];
    if (saved >= MAX_SAVED_SEARCHES) {
      throw new ConflictException({
        statusCode: 409,
        code: 'too_many_saved_searches',
        message: `Keep at most ${MAX_SAVED_SEARCHES} saved searches`,
      });
    }
    const [row] = await this.db
      .insert(savedPatientSearches)
      .values({
        userId,
        branchId: clinicId,
        name: input.name,
        query: input.query,
      })
      .returning({ id: savedPatientSearches.id });
    return row!;
  }

  async remove(clinicId: string, userId: string, searchId: string) {
    const [row] = await this.db
      .delete(savedPatientSearches)
      .where(
        and(eq(savedPatientSearches.id, searchId), this.mine(clinicId, userId)),
      )
      .returning({ id: savedPatientSearches.id });
    if (!row) throw new NotFoundException('Saved search not found');
    return row;
  }

  private mine(clinicId: string, userId: string) {
    return and(
      eq(savedPatientSearches.userId, userId),
      eq(savedPatientSearches.branchId, clinicId),
    );
  }
}
