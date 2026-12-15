import { parsePhoneNumberFromString } from 'libphonenumber-js';

export function normalizeInternationalPhone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('+') || /(?:ext\.?|x|#)/i.test(trimmed)) return null;

  const phoneNumber = parsePhoneNumberFromString(trimmed);
  return phoneNumber?.isValid() ? phoneNumber.number : null;
}
