import {
  checkRoleEligibilitySchema,
  verifyAuthenticatorSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CheckRoleEligibilityQueryDto extends createZodDto(
  checkRoleEligibilitySchema,
) {}

export class VerifyAuthenticatorDto extends createZodDto(
  verifyAuthenticatorSchema,
) {}
