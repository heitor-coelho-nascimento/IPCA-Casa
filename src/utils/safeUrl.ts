/**
 * Utilitários defensivos para validação de URLs externas e neutralização
 * contra injeção de fórmulas em planilhas CSV (CWE-1236 / CSV Formula Injection).
 */

/**
 * Permite exclusivamente URLs externas HTTPS válidas (bloqueia javascript:, data:, vbscript:, http:, etc.).
 * Retorna `null` caso a URL seja inválida ou utilize protocolo inseguro.
 */
export function sanitizeExternalHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  // Bloqueia caracteres de controle / CRLF
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Neutraliza valores que iniciam com caracteres interpretados como fórmulas
 * por Excel, LibreOffice Calc e Google Planilhas (=, +, -, @, TAB, CR)
 * e aplica escape padrão RFC 4180 com aspas duplas.
 */
export function sanitizeCsvCell(raw: unknown): string {
  const str = String(raw ?? '').replace(/\r?\n/g, ' ');
  const trimmedStart = str.replace(/^[ \t]+/, '');
  const needsFormulaGuard =
    /^[=+\-@\t\r]/.test(str) || /^[=+\-@]/.test(trimmedStart);
  const safe = needsFormulaGuard ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}
