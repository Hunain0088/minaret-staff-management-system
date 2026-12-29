import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.MSMS_DATA = mkdtempSync(path.join(tmpdir(), 'msms-local-'));
const web = mkdtempSync(path.join(tmpdir(), 'msms-web-')); process.env.MSMS_WEB = web;
for (const [n, t] of [['index.html', 'PORTAL'], ['connect.html', 'CONNECT'], ['ready.png', 'x']]) writeFileSync(path.join(web, n), t);
const { loadConfig, applyEnv } = await import('../src/local/config.js'), { serverCertificate, caFile } = await import('../src/local/certs.js'), { subnet, sameNet } = await import('../src/local/lan.js');

describe('Settings of a single-computer server', () => {
  it('are random, private and never overwritten', () => {
    const a = loadConfig(); expect(loadConfig()).toEqual(a); expect(a.dbAppPassword).not.toBe(a.dbOwnerPassword); expect(Buffer.from(a.backupKey, 'base64')).toHaveLength(32);
    if (process.platform !== 'win32') expect(statSync(path.join(process.env.MSMS_DATA!, 'config.json')).mode & 0o077).toBe(0);
  });
  it('trust no proxy', () => { const keep = { ...process.env }; applyEnv(loadConfig()); expect(process.env.TRUSTED_PROXIES).toBe(''); expect(process.env.INITIAL_AUTHORIZED_NETWORKS).toContain('127.0.0.1/32'); Object.assign(process.env, keep); });
  it('work out the network of an address', () => {
    const l = (address: string, netmask: string) => ({ name: 'Wi-Fi', address, netmask, mac: '' });
    expect(subnet(l('192.168.1.37', '255.255.255.0'))).toBe('192.168.1.0/24'); expect(subnet(l('10.4.5.6', '255.0.0.0'))).toBe('10.4.0.0/16'); expect(subnet(l('192.168.1.200', '255.255.255.128'))).toBe('192.168.1.128/25');
    expect(sameNet('192.168.1.9', l('192.168.1.37', '255.255.255.0'))).toBe(true); expect(sameNet('192.168.2.9', l('192.168.1.37', '255.255.255.0'))).toBe(false);
  });
});
describe('Certificates', () => {
  it('keep the authority, renew the server certificate when the address changes', async () => {
    const a = await serverCertificate('minaret.local', ['192.168.1.5']), ca = readFileSync(caFile, 'utf8'), again = await serverCertificate('minaret.local', ['192.168.1.5']); expect(again.cert).toBe(a.cert);
    const b = await serverCertificate('minaret.local', ['192.168.7.9']), c = new X509Certificate(b.cert), root = new X509Certificate(ca); expect(b.cert).not.toBe(a.cert); expect(readFileSync(caFile, 'utf8')).toBe(ca);
    expect(c.checkHost('minaret.local')).toBe('minaret.local'); expect(c.checkIP('192.168.7.9')).toBe('192.168.7.9'); expect(c.verify(root.publicKey)).toBe(true); expect(root.ca).toBe(true); expect(c.ca).toBe(false);
  });
});
describe('Web server', () => {
  let s: Awaited<ReturnType<typeof import('../src/local/web.js')['webServers']>>, ca = '';
  const get = (p: string, host = 'minaret.local', headers = {}) => new Promise<{ status: number; body: string; headers: any }>((ok, no) => { const r = https.get({ host: '127.0.0.1', port: (s.secure.address() as AddressInfo).port, path: p, servername: 'minaret.local', ca, headers: { host, ...headers } }, (x) => { let t = ''; x.on('data', (d) => { t += d; }); x.on('end', () => ok({ status: x.statusCode!, body: t, headers: x.headers })); }); r.on('error', no); });
  beforeAll(async () => {
    const { webServers } = await import('../src/local/web.js'), { default: express } = await import('express'), api = express(); api.get('/api/ping', (q, r) => void r.json({ ip: q.socket.remoteAddress }));
    const tls = await serverCertificate('minaret.local', ['127.0.0.1']); ca = readFileSync(caFile, 'utf8'); s = webServers(api, 'minaret.local', tls, 443);
    await new Promise<void>((ok) => s.secure.listen(0, '127.0.0.1', ok));
  });
  afterAll(() => { s.secure.close(); });
  it('serves the portal with a strict policy, and the API', async () => {
    const r = await get('/admin/anything'); expect(r.body).toBe('PORTAL'); expect(r.headers['content-security-policy']).toContain("script-src 'self'"); expect(r.headers['strict-transport-security']).toBeTruthy();
    expect(JSON.parse((await get('/api/ping')).body).ip).toContain('127.0.0.1');
  });
  it('sends any other name or a bare address to the real name', async () => { for (const h of ['127.0.0.1', 'evil.example']) { const r = await get('/api/ping', h); expect(r.status).toBe(308); expect(r.headers.location).toBe('https://minaret.local/api/ping'); } });
  it('accepts the IP address the request arrived at, and no other', async () => {
    const { ownAddress, siteOrigin } = await import('../src/middleware/http.js'), q = (host: string, localAddress = '192.168.10.20') => ({ headers: { host }, socket: { localAddress } }) as never;
    expect(siteOrigin(q('192.168.10.20'))).toBe('https://192.168.10.20'); expect(ownAddress(q('192.168.10.20:8443', '::ffff:192.168.10.20'))).toBe(true);
    for (const h of ['192.168.10.99', 'evil.example', '192.168.10.20.evil.example', '', 'minaret.local']) expect(siteOrigin(q(h)), h).toBe('https://staff.test'); expect(ownAddress(q('127.0.0.1', '127.0.0.1'))).toBe(false);
  });
  it('never serves files from outside the website', async () => { for (const p of ['/assets/../../config.json', '/assets/%2e%2e/%2e%2e/config.json', '/..%2fconfig.json']) expect((await get(p)).body).not.toContain('dbOwnerPassword'); });
});
