import { randomBytes } from 'node:crypto';
import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type SehatEligibility =
  | {
      eligible: true;
      /** The programme's reference, kept on the claim. */
      reference: string;
    }
  | { eligible: false; reason: 'not_enrolled' };

/**
 * Asks the Sehat Sahulat Programme whether a household is covered, by the
 * head of the household's CNIC (family members are covered through it).
 */
export interface SehatCardGateway {
  readonly name: string;
  readonly enabled: boolean;
  /** Throws if the programme can't be reached. */
  checkEligibility(cnic: string): Promise<SehatEligibility>;
}

export const SEHAT_CARD_GATEWAY = Symbol('SEHAT_CARD_GATEWAY');

/**
 * The sandbox: every CNIC is enrolled except one ending in 0, so both
 * answers can be tried.
 */
export class SandboxSehatCardGateway implements SehatCardGateway {
  readonly name = 'sandbox';
  readonly enabled = true;
  checkEligibility(cnic: string): Promise<SehatEligibility> {
    if (cnic.replace(/\D/g, '').endsWith('0')) {
      return Promise.resolve({ eligible: false, reason: 'not_enrolled' });
    }
    return Promise.resolve({
      eligible: true,
      reference: `SSP-${randomBytes(4).toString('hex').toUpperCase()}`,
    });
  }
}

export class DisabledSehatCardGateway implements SehatCardGateway {
  readonly name = 'none';
  readonly enabled = false;
  checkEligibility(): Promise<SehatEligibility> {
    return Promise.reject(new Error('No Sehat Card check is set up'));
  }
}

/** SEHAT_CARD_GATEWAY, else the sandbox everywhere but production. */
export const sehatCardGatewayProvider: Provider = {
  provide: SEHAT_CARD_GATEWAY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): SehatCardGateway => {
    const chosen =
      config.get<string>('SEHAT_CARD_GATEWAY') ??
      (config.get<string>('NODE_ENV') === 'production' ? 'none' : 'sandbox');
    return chosen === 'sandbox'
      ? new SandboxSehatCardGateway()
      : new DisabledSehatCardGateway();
  },
};
