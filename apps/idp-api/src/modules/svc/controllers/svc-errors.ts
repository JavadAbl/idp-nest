import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ClaimConflictError, ClaimNotFoundError, ClaimValidationError } from '#modules/claims/services/claim-errors.js';

/**
 * Map the claims service's domain errors onto HTTP responses for the /svc
 * surface — the svc twin of controllers/claim-errors.ts (same mapping, kept
 * separate so the two surfaces can evolve independently).
 */
export function mapSvcErrors<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((err: unknown) => {
    if (err instanceof ClaimValidationError) throw new BadRequestException(err.message);
    if (err instanceof ClaimNotFoundError) throw new NotFoundException(err.message);
    if (err instanceof ClaimConflictError) throw new ConflictException(err.message);
    throw err;
  });
}
