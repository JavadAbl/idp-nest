import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ClaimConflictError, ClaimNotFoundError, ClaimValidationError } from '../services/claim-errors.js';

/**
 * Map the claims service's domain errors onto proper HTTP responses.
 * Everything else propagates (500, as it should — those are real bugs).
 *
 * Before this existed, validation failures surfaced as bare 500s
 * ('invalid claim key', 'not in the approved catalog') — the admin UI had
 * no message to show and every typo looked like a server fault.
 */
export function mapClaimErrors<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((err: unknown) => {
    if (err instanceof ClaimValidationError) throw new BadRequestException(err.message);
    if (err instanceof ClaimNotFoundError) throw new NotFoundException(err.message);
    if (err instanceof ClaimConflictError) throw new ConflictException(err.message);
    throw err;
  });
}
