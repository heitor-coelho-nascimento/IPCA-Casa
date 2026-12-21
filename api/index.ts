import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';
import { createServerApp } from '../server.js';

let appPromise: Promise<Express> | null = null;

function getServerlessApp(): Promise<Express> {
  if (!appPromise) {
    appPromise = createServerApp({
      enableVite: false,
      enableStaticDist: false,
    }).catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const app = await getServerlessApp();
    if (req.url && !req.url.startsWith('/api')) {
      req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
    }

    await new Promise<void>((resolve, reject) => {
      const onDone = () => {
        res.off('finish', onDone);
        res.off('close', onDone);
        res.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        res.off('finish', onDone);
        res.off('close', onDone);
        res.off('error', onError);
        reject(err);
      };

      res.once('finish', onDone);
      res.once('close', onDone);
      res.once('error', onError);

      app(req as Parameters<Express>[0], res as Parameters<Express>[1]);
    });
  } catch (err) {
    const safeMsg =
      err instanceof Error ? err.message.slice(0, 180) : 'Erro interno ao inicializar a API.';
    console.error('[IPCA-Casa Vercel Serverless Error]', safeMsg);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          code: 'SERVERLESS_ERROR',
          error: 'Erro interno no servidor ao processar a solicitação.',
        })
      );
    }
  }
}
