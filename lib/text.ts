/** Digit runs that look like phone numbers: 8 to 15 digits, with optional +, spaces, dots, dashes or brackets. */
const PHONE_RE = /\+?\(?\d[\d\s().-]{6,}\d/g;

/** Finds substrings that look like phone numbers. */
export function findPhoneLike(text: string): string[] {
  return (text.match(PHONE_RE) ?? []).filter((m) => {
    const n = normalizeDigits(m).length;
    return n >= 8 && n <= 15;
  });
}

export function normalizeDigits(input: string): string {
  return input.replace(/\D/g, "");
}

/**
 * Normalizes a typed phone number to E.164, or null when it does not look like one.
 * "+44 7700 900123" stays international; a national number ("(555) 123-4567", "07700 900123") gets
 * the business's default country code, dropping a single leading trunk 0.
 */
export function parsePhone(input: string, defaultCountryCode: string): string | null {
  const text = input.trim();
  const candidate = findPhoneLike(text)[0];
  if (!candidate) return null;
  const digits = normalizeDigits(candidate);
  if (candidate.trim().startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (candidate.trim().startsWith("00")) return parsePhone(`+${digits.slice(2)}`, defaultCountryCode);
  const cc = normalizeDigits(defaultCountryCode);
  // Already includes the country code without a plus, e.g. "15551234567" for +1.
  if (cc && digits.startsWith(cc) && digits.length >= 10 + cc.length - 1 && digits.length <= 15) return `+${digits}`;
  const national = digits.replace(/^0/, "");
  const e164 = `+${cc}${national}`;
  return national.length >= 7 && e164.length <= 16 ? e164 : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Pulls the first email address out of a message, lowercased. */
export function parseEmail(input: string): string | null {
  const found = input.match(/[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]{2,}/)?.[0]?.replace(/[.]+$/, "");
  return found && EMAIL_RE.test(found) ? found.toLowerCase() : null;
}

export function render(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
}
