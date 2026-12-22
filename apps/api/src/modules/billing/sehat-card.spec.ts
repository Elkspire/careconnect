import { SandboxSehatCardGateway } from './sehat-card';

describe('the sandbox Sehat Card check', () => {
  const sehat = new SandboxSehatCardGateway();

  it('enrols every CNIC but one ending in 0, with a reference for the claim', async () => {
    const yes = await sehat.checkEligibility('35202-1234567-1');
    expect(yes.eligible).toBe(true);
    expect(yes.eligible && yes.reference).toMatch(/^SSP-[0-9A-F]{8}$/);
    expect(await sehat.checkEligibility('35202-1234567-0')).toEqual({
      eligible: false,
      reason: 'not_enrolled',
    });
  });
});
