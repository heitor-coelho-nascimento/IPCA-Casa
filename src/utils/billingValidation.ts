export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

export function isValidCpf(raw: string): boolean {
  const cpf = digitsOnly(raw);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(cpf[i]) * (10 - i);
  }
  let check1 = (sum * 10) % 11;
  if (check1 === 10) check1 = 0;
  if (check1 !== Number(cpf[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(cpf[i]) * (11 - i);
  }
  let check2 = (sum * 10) % 11;
  if (check2 === 10) check2 = 0;
  return check2 === Number(cpf[10]);
}

export function isValidCnpj(raw: string): boolean {
  const cnpj = digitsOnly(raw);
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigit = (slice: string, weights: number[]) => {
    const total = slice
      .split('')
      .reduce((acc, ch, idx) => acc + Number(ch) * weights[idx], 0);
    const mod = total % 11;
    return mod < 2 ? 0 : 11 - mod;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const d1 = calcDigit(cnpj.slice(0, 12), w1);
  if (d1 !== Number(cnpj[12])) return false;

  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const d2 = calcDigit(cnpj.slice(0, 13), w2);
  return d2 === Number(cnpj[13]);
}

export function isValidCpfCnpj(raw: string): boolean {
  const clean = digitsOnly(raw);
  if (clean.length === 11) return isValidCpf(clean);
  if (clean.length === 14) return isValidCnpj(clean);
  return false;
}

export function formatCpfCnpj(raw: string): string {
  const digits = digitsOnly(raw).slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/^(\d{3})(\d)/, '$1.$2')
      .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d)/, '.$1-$2');
  }
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d)/, '$1-$2');
}

export function isValidPhone(raw: string): boolean {
  const digits = digitsOnly(raw);
  return digits.length === 10 || digits.length === 11;
}

export function formatPhone(raw: string): string {
  const digits = digitsOnly(raw).slice(0, 11);
  if (digits.length <= 10) {
    return digits
      .replace(/^(\d{2})(\d)/, '($1) $2')
      .replace(/(\d{4})(\d)/, '$1-$2');
  }
  return digits
    .replace(/^(\d{2})(\d)/, '($1) $2')
    .replace(/(\d{5})(\d)/, '$1-$2');
}

export function isValidCep(raw: string): boolean {
  return digitsOnly(raw).length === 8;
}

export function formatCep(raw: string): string {
  const digits = digitsOnly(raw).slice(0, 8);
  return digits.replace(/^(\d{5})(\d)/, '$1-$2');
}

export function isValidLuhnCardNumber(raw: string): boolean {
  const digits = digitsOnly(raw);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

export function formatCardNumber(raw: string): string {
  const digits = digitsOnly(raw).slice(0, 16);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function detectCardBrand(raw: string): string {
  const digits = digitsOnly(raw);
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'American Express';
  if (/^(4011|4312|4389|4514|4576|5041|5066|5067|509|6277|6362|6363|650|651|655)/.test(digits)) {
    return 'Elo';
  }
  if (/^(606282|3841)/.test(digits)) return 'Hipercard';
  return 'Cartão';
}

export function parseCardExpiry(raw: string): { month: string; year: string } | null {
  const digits = digitsOnly(raw);
  if (digits.length !== 4 && digits.length !== 6) return null;
  const month = digits.slice(0, 2);
  const yearPart = digits.slice(2);
  const fullYear = yearPart.length === 2 ? `20${yearPart}` : yearPart;
  const mNum = Number(month);
  const yNum = Number(fullYear);
  if (mNum < 1 || mNum > 12 || !Number.isFinite(yNum)) return null;
  return { month, year: fullYear };
}

export function isCardExpiryValid(raw: string, now: Date = new Date()): boolean {
  const parsed = parseCardExpiry(raw);
  if (!parsed) return false;
  const expYear = Number(parsed.year);
  const expMonth = Number(parsed.month);
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  if (expYear < currentYear) return false;
  if (expYear === currentYear && expMonth < currentMonth) return false;
  if (expYear > currentYear + 20) return false;
  return true;
}

export function formatCardExpiry(raw: string): string {
  const digits = digitsOnly(raw).slice(0, 4);
  return digits.replace(/^(\d{2})(\d)/, '$1/$2');
}

export function isValidCvv(raw: string): boolean {
  const digits = digitsOnly(raw);
  return digits.length === 3 || digits.length === 4;
}
