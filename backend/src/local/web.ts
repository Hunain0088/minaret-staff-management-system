/** Serves the website and the API over HTTPS, and the "connect this device" page on the plain address of the server. Does here what Nginx does on Linux. */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import express, { type Express } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { isAuthorizedIp, normalizeIp } from '../lib/net.js';
import { CSP, sender, site } from '../lib/website.js';
import { direct, once, ownAddress } from '../middleware/http.js';
import { APP } from './config.js';
import { caFile } from './certs.js';

const ip = (req: express.Request) => normalizeIp(req.socket.remoteAddress);

export function webServers(api: Express, host: string, tls: { cert: string; key: string }, httpsPort: number, log: (m: string) => void = () => {}) {
  const files = site(process.env.MSMS_WEB ?? path.join(APP, 'web')), home = `https://${host}${httpsPort === 443 ? '' : `:${httpsPort}`}`;
  const send = sender(files);
  direct.on = true;
  const app = express(); app.disable('x-powered-by'); app.set('etag', 'strong');
  // The name, or the IP address of this computer: many phones cannot find names ending in .local. Anything else is sent to the name.
  app.use((req, res, next) => (req.hostname?.toLowerCase() === host || ownAddress(req) ? next() : void res.redirect(308, home + req.originalUrl)));
  app.use('/api/auth/login', rateLimit({ windowMs: 60_000, limit: 40, legacyHeaders: false, keyGenerator: (r) => ipKeyGenerator(ip(r) || '0.0.0.0'), handler: (_q, r) => void r.status(429).json({ success: false, error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts. Wait a minute and try again.' } }) }));
  app.use((req, res, next) => (req.path.startsWith('/api/') ? api(req, res, next) : next()));
  app.use((req, res, next) => {
    res.set({ // A phone without the school's certificate must be able to continue after the browser's warning; a remembered HSTS rule would shut it out.
      'Strict-Transport-Security': 'max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', 'Content-Security-Policy': CSP });
    if (!['GET', 'HEAD'].includes(req.method)) return void res.status(405).end();
    if (req.path.startsWith('/assets/')) return files.has(req.path) ? send(req, res, req.path, 'public, max-age=31536000, immutable') : void res.status(404).end();
    // The connect page loads this small picture to find out whether a phone knows the name and trusts the certificate.
    if (req.path === '/ready.png') { res.set('Cross-Origin-Resource-Policy', 'cross-origin'); return send(req, res, '/ready.png', 'no-store'); }
    send(req, res, files.has(req.path) && req.path !== '/connect.html' ? req.path : '/index.html', 'no-cache');
  });

  const plain = express(); plain.disable('x-powered-by');
  plain.use((_req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }); next(); });
  // Public information: the certificate has no secret in it, and phones need it before they can use HTTPS.
  plain.get('/msms-ca.crt', (_req, res) => void res.type('application/x-x509-ca-cert').set('Content-Disposition', 'attachment; filename="msms-ca.crt"').send(readFileSync(caFile)));
  plain.get('/connect.json', async (req, res) => { const a = ip(req); const allowed = await isAuthorizedIp(a).catch(() => null), here = normalizeIp(req.socket.localAddress);
    if (once(`page:${a}`, 600_000)) log(`Start page opened by ${a}${allowed === false ? ', network NOT authorized' : ''}: ${String(req.headers['user-agent'] ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 160)}`);
    res.set('Cache-Control', 'no-store').json({ home, byAddress: here && !here.startsWith('127.') ? `https://${here}${httpsPort === 443 ? '' : `:${httpsPort}`}` : home, ip: a, allowed });
  });
  for (const n of ['connect.js', 'connect.css', 'logo.png']) if (files.has(`/${n}`)) plain.get(`/${n}`, (req, res) => send(req, res, `/${n}`, 'no-cache'));
  plain.get('/', (req, res) => send(req, res, '/connect.html', 'no-cache'));
  // Any other page typed with http:// goes to the start page, which knows the way that works on this phone.
  plain.use((_req, res) => void res.redirect(302, '/'));

  const secure = https.createServer({ ...tls, minVersion: 'TLSv1.2' }, app), open = http.createServer(plain);
  // Phones keep their connection between two updates. Building a new secure one each time costs more than the answer itself, and closing early cuts off requests that are on their way.
  secure.keepAliveTimeout = 65_000; secure.headersTimeout = 70_000;
  // A browser opens up to six connections, so 500 phones may need 3000.
  secure.requestTimeout = 600_000; open.requestTimeout = 30_000; open.maxConnections = 1000; secure.maxConnections = 8000;
  return { secure, open, home };
}
