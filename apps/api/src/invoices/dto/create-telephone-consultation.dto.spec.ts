import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateTelephoneConsultationDto } from './create-telephone-consultation.dto';

describe('CreateTelephoneConsultationDto patientPhone validation', () => {
  const validatePhone = async (patientPhone: unknown) => validate(
    plainToInstance(CreateTelephoneConsultationDto, {
      patientPhone,
      items: [{}],
    }),
  );

  it.each([
    '+201012345678',
    '+965 69094016',
    '+201012345678',
    '+1 202 555 0123',
  ])('accepts supported phone format %s', async (patientPhone) => {
    await expect(validatePhone(patientPhone)).resolves.toEqual([]);
  });

  it.each(['+2010123456789', '+965 12345678', '+999 12345678', '123', '+965-ABC-1234', '+201012345678 ext 2'])(
    'rejects clearly invalid phone format %s',
    async (patientPhone) => {
      const errors = await validatePhone(patientPhone);

      expect(errors).toHaveLength(1);
      expect(errors[0].constraints?.isInternationalPhoneNumber).toBe('validation.phone.invalid');
    },
  );

  it.each([undefined, null, '', '   '])('allows an empty phone value: %p', async (patientPhone) => {
    await expect(validatePhone(patientPhone)).resolves.toEqual([]);
  });

  it('normalizes leading and trailing whitespace', async () => {
    const phone = plainToInstance(CreateTelephoneConsultationDto, {
      patientPhone: '  +201012345678  ',
      items: [{}],
    });

    expect(phone.patientPhone).toBe('+201012345678');
    await expect(validate(phone)).resolves.toEqual([]);
  });

  it('accepts a valid phone at the 50-character boundary', async () => {
    const phone = plainToInstance(CreateTelephoneConsultationDto, {
      patientPhone: `+20${' '.repeat(37)}1012345678`,
      items: [{}],
    });

    expect(phone.patientPhone).toHaveLength(50);
    await expect(validate(phone)).resolves.toEqual([]);
  });

  it('rejects a phone longer than the 50-character boundary', async () => {
    const errors = await validatePhone(`+20${' '.repeat(38)}1012345678`);

    expect(errors).toHaveLength(1);
    expect(errors[0].constraints?.maxLength).toBeDefined();
  });
});
