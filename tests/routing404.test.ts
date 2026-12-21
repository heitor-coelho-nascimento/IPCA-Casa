import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { createServerApp } from '../server';
import {
  AUTH_ROUTES,
  VALID_DASHBOARD_TABS,
  isAuthRoute,
  isKnownAppRoute,
  isProtectedAppRoute,
  parseValidDashboardTab,
  resolveSafeRoute,
} from '../src/config/routing';
import { PUBLIC_ROUTES } from '../src/config/seo';

describe('Tratamento Global de Rotas Inexistentes (404 -> /) e Integridade da Vercel/SPA', () => {
  let tempDistDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    tempDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ipca-casa-dist-'));
    const baseHtml = await fs.readFile(path.resolve(process.cwd(), 'index.html'), 'utf-8');
    await fs.writeFile(path.join(tempDistDir, 'index.html'), baseHtml, 'utf-8');
    await fs.mkdir(path.join(tempDistDir, 'assets'), { recursive: true });
    await fs.writeFile(
      path.join(tempDistDir, 'assets', 'app-test.js'),
      'console.log("ipca-casa-ok");',
      'utf-8'
    );

    const app = await createServerApp({
      enableVite: false,
      enableStaticDist: true,
      staticDistDir: tempDistDir,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    if (tempDistDir && fsSync.existsSync(tempDistDir)) {
      await fs.rm(tempDistDir, { recursive: true, force: true });
    }
  });

  describe('1. Classificação de rotas válidas vs inexistentes (client & server)', () => {
    it('Reconhece a página inicial, todas as rotas públicas, autenticação, /demo, /checkout e abas válidas do painel', () => {
      for (const publicPath of Object.keys(PUBLIC_ROUTES)) {
        expect(isKnownAppRoute(publicPath)).toBe(true);
        expect(resolveSafeRoute(publicPath)).toBe(publicPath);
      }

      for (const authPath of AUTH_ROUTES) {
        expect(isAuthRoute(authPath)).toBe(true);
        expect(isKnownAppRoute(authPath)).toBe(true);
        expect(resolveSafeRoute(authPath)).toBe(authPath);
      }

      expect(isKnownAppRoute('/demo')).toBe(true);
      expect(isKnownAppRoute('/checkout')).toBe(true);
      expect(isProtectedAppRoute('/checkout')).toBe(true);
      expect(isKnownAppRoute('/painel')).toBe(true);
      expect(parseValidDashboardTab('/painel')).toBe('visao-geral');

      for (const tab of VALID_DASHBOARD_TABS) {
        const tabPath = `/painel/${tab}`;
        expect(isKnownAppRoute(tabPath)).toBe(true);
        expect(isProtectedAppRoute(tabPath)).toBe(true);
        expect(parseValidDashboardTab(tabPath)).toBe(tab);
        expect(resolveSafeRoute(tabPath)).toBe(tabPath);
      }

      expect(isKnownAppRoute('/como-funciona/')).toBe(true);
      expect(resolveSafeRoute('/planos/?utm_source=teste')).toBe('/planos');
    });

    it('Rejeita URLs aleatórias, links quebrados, sub-rotas inválidas de /painel e páginas legadas, resolvendo sempre para / sem loop', () => {
      const invalidUrls = [
        '/pagina-que-nao-existe',
        '/aleatoria/123/xyz',
        '/painel/aba-inexistente',
        '/painel/visao-geral/subpagina-invalida',
        '/calculadora-antiga.html',
        '/index.html',
        '/sobre-nos',
        '/app/dashboard',
        '/api-docs-falsa',
      ];

      for (const badPath of invalidUrls) {
        expect(isKnownAppRoute(badPath)).toBe(false);
        expect(parseValidDashboardTab(badPath)).toBeNull();
        expect(resolveSafeRoute(badPath)).toBe('/');
      }

      expect(isKnownAppRoute('/')).toBe(true);
      expect(resolveSafeRoute('/')).toBe('/');
    });
  });

  describe('2. Comportamento HTTP real no servidor (cenários obrigatórios de acesso direto, refresh e redirecionamento)', () => {
    it('Cenário 1: Acesso direto à página inicial (/) retorna HTTP 200 e HTML válido da home', async () => {
      const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      const html = await res.text();
      expect(html).toContain('<div id="root"></div>');
      expect(html).toContain('IPCA-Casa');
    });

    it('Cenários 2 e 3: Acesso direto e atualização do navegador (F5) em rotas públicas e privadas válidas retornam HTTP 200 sem 404', async () => {
      const validPaths = [
        '/como-funciona',
        '/metodologia',
        '/ipca-oficial',
        '/planos',
        '/privacidade',
        '/termos',
        '/demo',
        '/login',
        '/cadastro',
        '/recuperar-senha',
        '/checkout',
        '/painel',
        '/painel/visao-geral',
        '/painel/configuracoes',
        '/painel/assinatura',
      ];

      for (const validPath of validPaths) {
        const res = await fetch(`${baseUrl}${validPath}`, { redirect: 'manual' });
        expect(res.status, `Esperado HTTP 200 em ${validPath}`).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/html');
      }
    });

    it('Cenário 4: Acesso a URL aleatória inexistente redireciona automaticamente para / sem loop e sem expor detalhes internos', async () => {
      const firstHop = await fetch(`${baseUrl}/rota-aleatoria-inexistente-987`, {
        redirect: 'manual',
      });
      expect(firstHop.status).toBe(302);
      expect(firstHop.headers.get('location')).toBe('/');
      expect(firstHop.headers.get('x-robots-tag')).toContain('noindex');

      const followed = await fetch(`${baseUrl}/rota-aleatoria-inexistente-987`, {
        redirect: 'follow',
      });
      expect(followed.status).toBe(200);
      expect(new URL(followed.url).pathname).toBe('/');
      const body = await followed.text();
      expect(body).not.toContain('Error:');
      expect(body).not.toContain('at ');
      expect(body).not.toContain('NOT_FOUND');
    });

    it('Cenários 5 e 6: Rota inexistente estando autenticado (Authorization header) ou deslogado redireciona para / preservando segurança', async () => {
      const guestRes = await fetch(`${baseUrl}/area-restrita-invalida`, { redirect: 'manual' });
      expect(guestRes.status).toBe(302);
      expect(guestRes.headers.get('location')).toBe('/');

      const authRes = await fetch(`${baseUrl}/painel/aba-que-nao-existe`, {
        method: 'GET',
        headers: { Authorization: 'Bearer fake.session.header' },
        redirect: 'manual',
      });
      expect(authRes.status).toBe(302);
      expect(authRes.headers.get('location')).toBe('/');

      const authRandomRes = await fetch(`${baseUrl}/alguma-url-qualquer-logado`, {
        method: 'GET',
        headers: { Authorization: 'Bearer fake.session.header' },
        redirect: 'manual',
      });
      expect(authRandomRes.status).toBe(302);
      expect(authRandomRes.headers.get('location')).toBe('/');
    });

    it('Cenário 7: Links quebrados e URLs antigas (.html ou caminhos legados) redirecionam para /, mantendo /api e ativos estáticos intactos', async () => {
      const brokenLinks = [
        '/calculadora-antiga.html',
        '/v1/simulacao/resultado',
        '/sobre/equipe-antiga',
        '/plano-gratis',
      ];

      for (const legacyUrl of brokenLinks) {
        const res = await fetch(`${baseUrl}${legacyUrl}`, { redirect: 'manual' });
        expect(res.status, `Esperado 302 em ${legacyUrl}`).toBe(302);
        expect(res.headers.get('location')).toBe('/');
      }

      const validAsset = await fetch(`${baseUrl}/assets/app-test.js`, { redirect: 'manual' });
      expect(validAsset.status).toBe(200);

      const missingAsset = await fetch(`${baseUrl}/assets/nao-existe.js`, { redirect: 'manual' });
      expect(missingAsset.status).toBe(404);

      const missingApi = await fetch(`${baseUrl}/api/endpoint-inexistente`, { redirect: 'manual' });
      expect(missingApi.status).toBe(404);
      const apiBody = (await missingApi.json()) as { error?: string; stack?: unknown };
      expect(apiBody.error).toBe('Endpoint da API não encontrado.');
      expect(apiBody.stack).toBeUndefined();

      const robotsRes = await fetch(`${baseUrl}/robots.txt`, { redirect: 'manual' });
      expect(robotsRes.status).toBe(200);
      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`, { redirect: 'manual' });
      expect(sitemapRes.status).toBe(200);
      const llmsRes = await fetch(`${baseUrl}/llms.txt`, { redirect: 'manual' });
      expect(llmsRes.status).toBe(200);
    });
  });

  describe('3. Configuração Vercel (vercel.json) para evitar 404 NOT_FOUND de SPA e API', () => {
    it('Define rewrites para /api/(.*) -> /api/index e fallback SPA para /index.html preservando ativos técnicos', async () => {
      const rawVercel = await fs.readFile(path.resolve(process.cwd(), 'vercel.json'), 'utf-8');
      const parsed = JSON.parse(rawVercel) as {
        rewrites?: Array<{ source: string; destination: string }>;
      };

      expect(Array.isArray(parsed.rewrites)).toBe(true);
      expect(parsed.rewrites?.length).toBeGreaterThanOrEqual(2);

      const apiRule = parsed.rewrites!.find((r) => r.destination === '/api/index');
      expect(apiRule).toBeDefined();
      expect(apiRule?.source).toBe('/api/(.*)');

      const spaRule = parsed.rewrites!.find((r) => r.destination === '/index.html');
      expect(spaRule).toBeDefined();

      const matcher = new RegExp(`^${spaRule!.source}$`);

      expect(matcher.test('/')).toBe(true);
      expect(matcher.test('/como-funciona')).toBe(true);
      expect(matcher.test('/planos')).toBe(true);
      expect(matcher.test('/painel/visao-geral')).toBe(true);
      expect(matcher.test('/url-inexistente-aleatoria')).toBe(true);
      expect(matcher.test('/apicultura-teste')).toBe(true);
      expect(matcher.test('/assets-antigos')).toBe(true);

      expect(matcher.test('/api')).toBe(false);
      expect(matcher.test('/api/billing/health')).toBe(false);
      expect(matcher.test('/api/webhooks/asaas')).toBe(false);
      expect(matcher.test('/assets/index-abc.js')).toBe(false);
      expect(matcher.test('/images/og-ipca-casa.png')).toBe(false);
      expect(matcher.test('/favicon.svg')).toBe(false);
      expect(matcher.test('/robots.txt')).toBe(false);
      expect(matcher.test('/sitemap.xml')).toBe(false);
      expect(matcher.test('/llms.txt')).toBe(false);
    });
  });
});
