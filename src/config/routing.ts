import { PUBLIC_ROUTES, normalizeRoutePath } from './seo.js';

export type NavTab =
  | 'visao-geral'
  | 'importacao-inteligente'
  | 'impacto-no-bolso'
  | 'pix-ou-cartao'
  | 'ipca-oficial'
  | 'minha-cesta-familiar'
  | 'precos-e-historico'
  | 'analise-da-inflacao'
  | 'renda-e-poder-de-compra'
  | 'estrategias-de-economia'
  | 'relatorios'
  | 'assinatura'
  | 'configuracoes';

export const VALID_DASHBOARD_TABS: readonly NavTab[] = [
  'visao-geral',
  'importacao-inteligente',
  'impacto-no-bolso',
  'pix-ou-cartao',
  'ipca-oficial',
  'minha-cesta-familiar',
  'precos-e-historico',
  'analise-da-inflacao',
  'renda-e-poder-de-compra',
  'estrategias-de-economia',
  'relatorios',
  'assinatura',
  'configuracoes',
];

export const AUTH_ROUTES = ['/login', '/cadastro', '/recuperar-senha'] as const;
export const DEMO_PROFILE_ROUTES = ['/demo/pessoal', '/demo/negocios', '/demo/estudante'] as const;
export const SPECIAL_APP_ROUTES = ['/demo', ...DEMO_PROFILE_ROUTES, '/checkout'] as const;

/**
 * Extrai e valida a aba do painel a partir do caminho.
 * Retorna null se o caminho não for /painel ou /painel/<aba-válida>.
 */
export function parseValidDashboardTab(rawPath: string): NavTab | null {
  const clean = normalizeRoutePath(rawPath);
  if (clean === '/painel') return 'visao-geral';
  if (clean.startsWith('/painel/')) {
    const candidate = clean.slice('/painel/'.length);
    if (!candidate || candidate.includes('/')) {
      return null;
    }
    return VALID_DASHBOARD_TABS.includes(candidate as NavTab) ? (candidate as NavTab) : null;
  }
  return null;
}

export function isAuthRoute(rawPath: string): boolean {
  const clean = normalizeRoutePath(rawPath);
  return (AUTH_ROUTES as readonly string[]).includes(clean);
}

export function isProtectedAppRoute(rawPath: string): boolean {
  const clean = normalizeRoutePath(rawPath);
  return clean === '/checkout' || parseValidDashboardTab(clean) !== null;
}

/**
 * Retorna true apenas para rotas conhecidas e suportadas pelo IPCA-Casa
 * (rotas públicas, autenticação, demonstração, checkout e abas válidas do painel).
 * Qualquer URL desconhecida, legada ou sub-rota inválida retorna false.
 */
export function isKnownAppRoute(rawPath: string): boolean {
  const clean = normalizeRoutePath(rawPath);
  if (Boolean(PUBLIC_ROUTES[clean])) return true;
  if (isAuthRoute(clean)) return true;
  if ((SPECIAL_APP_ROUTES as readonly string[]).includes(clean)) return true;
  if (parseValidDashboardTab(clean) !== null) return true;
  return false;
}

/**
 * Resolve o destino seguro da navegação SPA.
 * Sempre retorna '/' para URLs desconhecidas ou inválidas (sem risco de loop, pois '/' é válida).
 */
export function resolveSafeRoute(rawPath: string): string {
  const clean = normalizeRoutePath(rawPath);
  return isKnownAppRoute(clean) ? clean : '/';
}
