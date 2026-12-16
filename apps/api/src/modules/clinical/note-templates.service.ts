import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { NoteTemplateInput } from '@careconnect/validation';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  clinics,
  clinicStaff,
  noteTemplates,
} from '../../common/database/schema';
import { withIcd10Titles } from './clinical.service';

/** Another template in the practice has this name, in any case. */
function duplicateName(err: unknown): never {
  const e = err as { code?: string; cause?: { code?: string } };
  if (e?.code === '23505' || e?.cause?.code === '23505') {
    throw new ConflictException({
      code: 'duplicate_name',
      message: 'The practice already has a template with this name',
    });
  }
  throw err;
}

/**
 * Note templates belong to the practice: anyone who writes notes can use
 * and add them; whoever added one, and the owner, can change or delete it.
 */
@Injectable()
export class NoteTemplatesService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** The practice behind this branch, and whether the caller owns it. */
  private async scope(callerId: string, clinicId: string) {
    const [row] = await this.db
      .select({
        organisationId: clinics.organisationId,
        role: clinicStaff.role,
      })
      .from(clinics)
      .innerJoin(
        clinicStaff,
        and(
          eq(clinicStaff.clinicId, clinics.id),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!row) throw new NotFoundException('Clinic not found');
    return {
      organisationId: row.organisationId,
      isOwner: row.role === 'owner',
    };
  }

  async list(callerId: string, clinicId: string) {
    const { organisationId, isOwner } = await this.scope(callerId, clinicId);
    const rows = await this.db
      .select()
      .from(noteTemplates)
      .where(eq(noteTemplates.organisationId, organisationId))
      .orderBy(sql`lower(${noteTemplates.name})`);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      notes: r.notes,
      diagnosis: r.diagnosis,
      diagnosisCodes: r.diagnosisCodes,
      history: r.history,
      canEdit: isOwner || r.createdBy === callerId,
    }));
  }

  async create(callerId: string, clinicId: string, input: NoteTemplateInput) {
    const { organisationId } = await this.scope(callerId, clinicId);
    const [row] = await this.db
      .insert(noteTemplates)
      .values({
        ...withIcd10Titles(input),
        diagnosis: input.diagnosis || null,
        organisationId,
        createdBy: callerId,
      })
      .returning({ id: noteTemplates.id })
      .catch(duplicateName);
    return row!;
  }

  async update(
    callerId: string,
    clinicId: string,
    templateId: string,
    input: NoteTemplateInput,
  ) {
    await this.assertCanEdit(callerId, clinicId, templateId);
    const [row] = await this.db
      .update(noteTemplates)
      .set({
        ...withIcd10Titles(input),
        diagnosis: input.diagnosis || null,
        updatedAt: new Date(),
      })
      .where(eq(noteTemplates.id, templateId))
      .returning({ id: noteTemplates.id })
      .catch(duplicateName);
    if (!row) throw new NotFoundException('Template not found');
    return row;
  }

  async remove(callerId: string, clinicId: string, templateId: string) {
    await this.assertCanEdit(callerId, clinicId, templateId);
    await this.db.delete(noteTemplates).where(eq(noteTemplates.id, templateId));
  }

  private async assertCanEdit(
    callerId: string,
    clinicId: string,
    templateId: string,
  ) {
    const { organisationId, isOwner } = await this.scope(callerId, clinicId);
    const [row] = await this.db
      .select({ createdBy: noteTemplates.createdBy })
      .from(noteTemplates)
      .where(
        and(
          eq(noteTemplates.id, templateId),
          eq(noteTemplates.organisationId, organisationId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Template not found');
    if (!isOwner && row.createdBy !== callerId) {
      throw new ForbiddenException(
        'Only whoever added a template, or the owner, can change it',
      );
    }
  }
}
