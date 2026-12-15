import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { UpdateClaimInput } from '@careconnect/validation';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  familyMembers,
  insuranceClaimEvents,
  insuranceClaims,
  invoices,
  patients,
  practitioners,
} from '../../common/database/schema';
import { postToLedger } from '../ledger/ledger';
import { claimLines } from './ledger-postings';

/** The newest this many: a branch's working list, not an archive. */
const CLAIMS_SHOWN = 500;

/**
 * Insurance claims: what Sehat Card, an insurer or a panel owes for a
 * visit, raised when the visit is paid off at the desk (BillingService),
 * then followed through the payer here.
 */
@Injectable()
export class ClaimsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async list(clinicId: string) {
    const claims = await this.db
      .select({
        id: insuranceClaims.id,
        number: insuranceClaims.number,
        invoiceId: insuranceClaims.invoiceId,
        invoiceNumber: invoices.number,
        payer: insuranceClaims.payer,
        amount: insuranceClaims.amount,
        approvedAmount: insuranceClaims.approvedAmount,
        status: insuranceClaims.status,
        payerReference: insuranceClaims.payerReference,
        createdAt: insuranceClaims.createdAt,
        updatedAt: insuranceClaims.updatedAt,
        visitAt: appointments.scheduledStart,
        practitionerFullName: practitioners.fullName,
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        patientMrn: sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
      })
      .from(insuranceClaims)
      .innerJoin(invoices, eq(invoices.id, insuranceClaims.invoiceId))
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(insuranceClaims.clinicId, clinicId))
      .orderBy(desc(insuranceClaims.createdAt))
      .limit(CLAIMS_SHOWN);
    const events = claims.length
      ? await this.db
          .select({
            claimId: insuranceClaimEvents.claimId,
            status: insuranceClaimEvents.status,
            note: insuranceClaimEvents.note,
            createdAt: insuranceClaimEvents.createdAt,
          })
          .from(insuranceClaimEvents)
          .where(
            inArray(
              insuranceClaimEvents.claimId,
              claims.map((c) => c.id),
            ),
          )
          .orderBy(asc(insuranceClaimEvents.createdAt))
      : [];
    return claims.map((c) => ({
      ...c,
      history: events
        .filter((e) => e.claimId === c.id)
        .map(({ claimId: _claimId, ...e }) => e),
    }));
  }

  /** A step along the way, kept in the claim's history. */
  async update(
    clinicId: string,
    claimId: string,
    input: UpdateClaimInput,
    callerId: string,
  ) {
    await this.db.transaction(async (tx) => {
      const [claim] = await tx
        .select({
          organisationId: insuranceClaims.organisationId,
          payer: insuranceClaims.payer,
          amount: insuranceClaims.amount,
          status: insuranceClaims.status,
          approvedAmount: insuranceClaims.approvedAmount,
        })
        .from(insuranceClaims)
        .where(
          and(
            eq(insuranceClaims.id, claimId),
            eq(insuranceClaims.clinicId, clinicId),
          ),
        )
        .for('update')
        .limit(1);
      if (!claim) throw new NotFoundException('Claim not found');
      if (
        input.approvedAmount !== undefined &&
        input.approvedAmount > claim.amount
      ) {
        throw new ConflictException({
          code: 'over_claimed',
          message: 'The payer can’t approve more than was claimed',
        });
      }
      const approves = input.status === 'approved' || input.status === 'paid';
      const [updated] = await tx
        .update(insuranceClaims)
        .set({
          status: input.status,
          ...(approves && { approvedAmount: input.approvedAmount }),
          ...(input.payerReference !== undefined && {
            payerReference: input.payerReference || null,
          }),
          updatedAt: new Date(),
        })
        .where(eq(insuranceClaims.id, claimId))
        .returning({
          amount: insuranceClaims.amount,
          status: insuranceClaims.status,
          approvedAmount: insuranceClaims.approvedAmount,
        });
      const [event] = await tx
        .insert(insuranceClaimEvents)
        .values({
          claimId,
          status: input.status,
          note: input.note || null,
          createdBy: callerId,
        })
        .returning({ id: insuranceClaimEvents.id });
      await postToLedger(tx, {
        organisationId: claim.organisationId,
        clinicId,
        kind: 'claim',
        sourceId: event!.id,
        createdBy: callerId,
        lines: claimLines(claim.payer, claim, updated!),
      });
    });
    const all = await this.list(clinicId);
    return all.find((c) => c.id === claimId)!;
  }
}
