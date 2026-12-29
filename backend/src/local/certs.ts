/**
 * The school's own certificate authority (made once) and the server certificate (renewed when it nears its end or the address changes).
 * The authority may only vouch for this one name and for private addresses, so trusting it on a phone cannot affect any other website.
 */
import { randomBytes, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import 'reflect-metadata';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, id_ce_nameConstraints, NameConstraints } from '@peculiar/asn1-x509';
import * as x509 from '@peculiar/x509';
import { DATA } from './config.js';

x509.cryptoProvider.set(webcrypto as never);
const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const, dir = path.join(DATA, 'certs'), f = (n: string) => path.join(dir, n);
const DAY = 864e5, PRIVATE = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
export const caFile = f('msms-ca.crt');

const serial = () => { const b = randomBytes(16); b[0] = (b[0] & 0x7f) | 0x40; return b.toString('hex'); };
const pemKey = async (k: webcrypto.CryptoKey) => x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', k), 'PRIVATE KEY');
const readKey = (pem: string) => webcrypto.subtle.importKey('pkcs8', x509.PemConverter.decodeFirst(pem), alg, true, ['sign']);
const newKeys = () => webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as Promise<webcrypto.CryptoKeyPair>;
const save = (n: string, text: string, secret = false) => writeFileSync(f(n), text, { mode: secret ? 0o600 : 0o644 });

function limitedTo(host: string) {
  const subtree = (g: Partial<GeneralName>) => new GeneralSubtree({ base: new GeneralName(g) });
  const permitted = new GeneralSubtrees([subtree({ dNSName: host }), ...PRIVATE.map((p) => subtree({ iPAddress: p }))]);
  return new x509.Extension(id_ce_nameConstraints, true, AsnConvert.serialize(new NameConstraints({ permittedSubtrees: permitted })));
}
async function authority(host: string) {
  if (existsSync(f('ca.key')) && existsSync(caFile)) return { cert: new x509.X509Certificate(readFileSync(caFile, 'utf8')), key: await readKey(readFileSync(f('ca.key'), 'utf8')) };
  const keys = await newKeys(), from = new Date(Date.now() - DAY);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(), name: 'O=Minaret Education System, CN=Minaret Staff System CA', notBefore: from, notAfter: new Date(+from + 3650 * DAY), signingAlgorithm: alg, keys: keys as never,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true), await x509.SubjectKeyIdentifierExtension.create(keys.publicKey as never), limitedTo(host)],
  });
  save('ca.key', await pemKey(keys.privateKey), true); save('msms-ca.crt', cert.toString('pem') + '\n');
  return { cert, key: keys.privateKey };
}
/** Certificate and key for HTTPS. The address is included so that a computer opening it by IP is sent on without a warning. */
export async function serverCertificate(host: string, addresses: string[]) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const want = JSON.stringify([host, ...addresses]), ca = await authority(host);
  if (existsSync(f('server.json')) && existsSync(f('server.key')) && existsSync(f('server.crt'))) {
    const cert = readFileSync(f('server.crt'), 'utf8');
    if (readFileSync(f('server.json'), 'utf8') === want && +new x509.X509Certificate(cert).notAfter > Date.now() + 60 * DAY) return { cert, key: readFileSync(f('server.key'), 'utf8') };
  }
  const keys = await newKeys(), from = new Date(Date.now() - DAY);
  const cert = await x509.X509CertificateGenerator.create({
    // 820 days: Apple devices refuse longer server certificates.
    serialNumber: serial(), subject: `CN=${host}`, issuer: ca.cert.subject, notBefore: from, notAfter: new Date(+from + 820 * DAY), signingAlgorithm: alg, publicKey: keys.publicKey as never, signingKey: ca.key as never,
    extensions: [new x509.BasicConstraintsExtension(false, undefined, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true), new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]), new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: host }, ...['127.0.0.1', ...addresses].map((value) => ({ type: 'ip' as const, value }))]), await x509.AuthorityKeyIdentifierExtension.create(ca.cert.publicKey)],
  });
  const out = { cert: cert.toString('pem') + '\n', key: await pemKey(keys.privateKey) };
  save('server.crt', out.cert); save('server.key', out.key, true); save('server.json', want);
  return out;
}
export const caFingerprint = async () => Buffer.from(await new x509.X509Certificate(readFileSync(caFile, 'utf8')).getThumbprint('SHA-256')).toString('hex').toUpperCase().match(/../g)!.join(':');
