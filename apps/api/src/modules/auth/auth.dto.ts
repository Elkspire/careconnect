import {
  checkRoleEligibilitySchema,
  setPinSchema,
  unlockSchema,
  verifyAuthenticatorSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CheckRoleEligibilityQueryDto extends createZodDto(
  checkRoleEligibilitySchema,
) {}

export class VerifyAuthenticatorDto extends createZodDto(
  verifyAuthenticatorSchema,
) {}

export class SetPinDto extends createZodDto(setPinSchema) {}
export class UnlockDto extends createZodDto(unlockSchema) {}
