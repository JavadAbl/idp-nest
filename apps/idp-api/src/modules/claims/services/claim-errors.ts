/**
 * Domain errors for the claims service (docs/04). The service is shared by
 * the admin HTTP controllers AND the broker consumer — the broker path
 * catches and audits everything itself, so the service must NOT throw
 * Nest HTTP exceptions directly. Controllers translate these into 400/404
 * responses (see controllers/claim-errors.ts).
 */

export class ClaimValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaimValidationError';
  }
}

export class ClaimNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaimNotFoundError';
  }
}

export class ClaimConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaimConflictError';
  }
}
