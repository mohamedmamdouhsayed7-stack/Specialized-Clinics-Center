import {
  registerDecorator,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { normalizeInternationalPhone } from './international-phone';

@ValidatorConstraint({ name: 'isInternationalPhoneNumber', async: false })
class IsInternationalPhoneNumberConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    // National-format numbers are intentionally rejected because no default country is assumed.
    return typeof value === 'string' && normalizeInternationalPhone(value) !== null;
  }

  defaultMessage(): string {
    return 'validation.phone.invalid';
  }
}

export function IsInternationalPhoneNumber(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isInternationalPhoneNumber',
      target: object.constructor,
      propertyName: propertyName.toString(),
      options: validationOptions,
      validator: IsInternationalPhoneNumberConstraint,
    });
  };
}
