import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';

/**
 * Absolute http(s) URL validator that ALLOWS localhost / 127.0.0.1 hosts —
 * class-validator's built-in @IsUrl rejects them, but every seeded dev
 * client (inventory-demo :4000, hr-portal :4100, admin-console) redirects
 * to localhost. Same rules otherwise: absolute URL, http/https only.
 */
@ValidatorConstraint({ name: 'isHttpUrlAllowingLocalhost', async: false })
export class IsHttpUrlAllowingLocalhostConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be an absolute http(s) URL (localhost allowed)`;
  }
}

/** Decorator form: @IsHttpUrlAllowingLocalhost({ each: true }) for arrays. */
export function IsHttpUrlAllowingLocalhost(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isHttpUrlAllowingLocalhost',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      constraints: [],
      validator: IsHttpUrlAllowingLocalhostConstraint,
    });
  };
}
