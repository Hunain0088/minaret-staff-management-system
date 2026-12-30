/** The built website, served by this program itself. Used by the Windows server and in the cloud. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import express from 'express';

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.apk': 'application/vnd.android.package-archive' };
type Asset = { body: Buffer; gz?: Buffer; type: string };

/** Every file is read once at start, so no request can reach anything else on the disk. */
export function site(root: string) {
  const files = new Map<string, Asset>();
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p); else { const body = readFileSync(p), type = TYPES[path.extname(n)] ?? 'application/octet-stream'; files.set('/' + path.relative(root, p).split(path.sep).join('/'), { body, type, gz: /text|json|svg/.test(type) ? gzipSync(body) : undefined }); } } };
  if (!existsSync(root)) throw new Error(`The website files are missing: ${root}`);
  walk(root); return files;
}
export const sender = (files: Map<string, Asset>) => (req: express.Request, res: express.Response, name: string, cache: string) => {
  const a = files.get(name)!; res.type(a.type).setHeader('Cache-Control', cache); res.vary('Accept-Encoding');
  if (a.gz && /\bgzip\b/.test(String(req.headers['accept-encoding']))) return void res.setHeader('Content-Encoding', 'gzip').send(a.gz);
  res.send(a.body);
};

export function website(root: string) {
  const files = site(root), send = sender(files), app = express(); app.disable('x-powered-by'); app.set('etag', 'strong');
  app.use((req, res) => {
    // Staff only: search engines are asked to stay away.
    res.set({ 'Strict-Transport-Security': 'max-age=31536000', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', 'Content-Security-Policy': CSP });
    if (!['GET', 'HEAD'].includes(req.method)) return void res.status(405).end();
    if (req.path === '/robots.txt') return void res.type('text/plain').send('User-agent: *\nDisallow: /\n');
    if (req.path.startsWith('/assets/')) return files.has(req.path) ? send(req, res, req.path, 'public, max-age=31536000, immutable') : void res.status(404).end();
    // An unknown file there must not answer with the website: the app would take the page for a new version.
    if (req.path.startsWith('/app/')) return files.has(req.path) ? send(req, res.attachment(path.posix.basename(req.path)), req.path, 'no-cache') : void res.status(404).end();
    send(req, res, files.has(req.path) && !/^\/connect\./.test(req.path) ? req.path : '/index.html', 'no-cache');
  });
  return app;
}
