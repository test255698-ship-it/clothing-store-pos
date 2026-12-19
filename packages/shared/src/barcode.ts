/**
 * Internal barcodes are EAN-13 with the GS1 "restricted circulation" prefix
 * 200, so any retail scanner reads them and they never collide with real
 * manufacturer barcodes. Layout: 200 + 9-digit sequence + check digit.
 */

export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error('EAN-13 body must be 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(first12[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function internalBarcode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999_999_999) {
    throw new Error('Barcode sequence out of range');
  }
  const body = `200${String(sequence).padStart(9, '0')}`;
  return body + String(ean13CheckDigit(body));
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}
