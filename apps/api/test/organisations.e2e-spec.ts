import { eq } from 'drizzle-orm';
import {
  clinics,
  clinicStaff,
  organisations,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/app';

/**
 * Clinics are branches of organisations (0027_organisations.sql). Ownership
 * sits on the organisation, so it has to reach every branch: a new clinic
 * starts a practice, and deleting the owner's account takes the practice
 * and all of its branches with it.
 */
describe('Organisations and branches (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let firstBranchId: string;
  let organisationId: string;
  let secondBranchId: string;

  beforeAll(async () => {
    t = await createTestApp();
    ({ owner, clinicId: firstBranchId } = await createClinicWithOwner(t));
  });
  afterAll(async () => {
    // Only left behind if the deletion test failed.
    if (organisationId) {
      await t.db
        .delete(organisations)
        .where(eq(organisations.id, organisationId));
    }
    await t.close();
  });

  it('creating a clinic starts a clinic organisation owned by the practitioner', async () => {
    const [branch] = await t.db
      .select({
        organisationId: clinics.organisationId,
        type: organisations.type,
        ownerPractitionerId: organisations.ownerPractitionerId,
        organisationName: organisations.name,
        branchName: clinics.name,
      })
      .from(clinics)
      .innerJoin(organisations, eq(organisations.id, clinics.organisationId))
      .where(eq(clinics.id, firstBranchId));
    expect(branch).toMatchObject({
      type: 'clinic',
      ownerPractitionerId: owner.id,
    });
    expect(branch!.organisationName).toBe(branch!.branchName);
    organisationId = branch!.organisationId;

    const staff = await t.db
      .select({ role: clinicStaff.role })
      .from(clinicStaff)
      .where(eq(clinicStaff.clinicId, firstBranchId));
    expect(staff).toEqual([{ role: 'owner' }]);
  });

  it("the owner's account covers every branch of their organisation", async () => {
    const [second] = await t.db
      .insert(clinics)
      .values({
        organisationId,
        slug: `e2e-second-branch-${firstBranchId.slice(0, 8)}`,
        name: 'E2E Second Branch',
        city: 'Lahore',
        area: 'Johar Town',
        address: '2 Test Road',
      })
      .returning({ id: clinics.id });
    secondBranchId = second!.id;

    const res = await t
      .http()
      .get('/me/deletion-preview')
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    const owned = (res.body as { ownedClinics: { id: string }[] }).ownedClinics;
    expect(owned.map((c) => c.id).sort()).toEqual(
      [firstBranchId, secondBranchId].sort(),
    );
  });

  it("deleting the owner's account removes the organisation and all its branches", async () => {
    await t
      .http()
      .delete('/me')
      .auth(owner.token, { type: 'bearer' })
      .expect(204);

    expect(
      await t.db.$count(organisations, eq(organisations.id, organisationId)),
    ).toBe(0);
    expect(
      await t.db.$count(clinics, eq(clinics.organisationId, organisationId)),
    ).toBe(0);
    organisationId = '';
  });
});
