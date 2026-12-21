import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';
import { createServerApp } from '../server';

let appPromise: Promise<Express> | null = null;

function getServerlessApp(): Promise<Express> {
  if (!appPromise) {
    appPromise = createServerApp({
      enableVite: false,
      enableStaticDist: false,
    });
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
}
