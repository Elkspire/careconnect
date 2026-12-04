import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { UpdateQuietHoursInput } from '@careconnect/validation';
import { eq } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { clinics } from '../../common/database/schema';

@Injectable()
export class QuietHoursService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async get(clinicId: string): Promise<UpdateQuietHoursInput> {
    const [row] = await this.db
      .select({ quietStart: clinics.quietStart, quietEnd: clinics.quietEnd })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!row) throw new NotFoundException(`Clinic not found`);
    return {
      quietStart: row.quietStart?.slice(0, 5) ?? null,
      quietEnd: row.quietEnd?.slice(0, 5) ?? null,
    };
  }

  async update(clinicId: string, input: UpdateQuietHoursInput) {
    await this.db
      .update(clinics)
      .set({ quietStart: input.quietStart, quietEnd: input.quietEnd })
      .where(eq(clinics.id, clinicId));
    return this.get(clinicId);
  }
}
