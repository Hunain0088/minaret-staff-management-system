import ipaddr from 'ipaddr.js';
import { isCloud } from '../env.js';
import { db } from '../db.js';
import { bad } from './errors.js';

type Range = { net: ipaddr.IPv4 | ipaddr.IPv6; bits: number; kind: 'ALLOW' | 'BLOCK' };
let cache: { at: number; ranges: Range[] } | null = null;
export const clearNetworkCache = () => { cache = null; };

const parseIp = (ip: string) => ipaddr.process(ip.split('%')[0]);
export function normalizeIp(ip: string | undefined) {
  try { return parseIp(ip ?? '').toString(); } catch { return ''; }
}

export function parseCidr(input: string) {
  let net, bits;
  try { [net, bits] = ipaddr.parseCIDR(input.trim()); } catch { throw bad('Enter a network in CIDR form, for example 192.168.10.0/24.'); }
  const base = net.kind() === 'ipv4' ? ipaddr.IPv4.networkAddressFromCIDR(input.trim()) : ipaddr.IPv6.networkAddressFromCIDR(input.trim());
  return { net: base as ipaddr.IPv4 | ipaddr.IPv6, bits, cidr: `${base}/${bits}` };
}

/** Rejects ranges that could let internet or oversized networks in by mistake. */
export function assertSensibleAllowRange(cidr: string) {
  const { net, bits } = parseCidr(cidr);
  const range = net.range();
  if (isCloud()) {
    // The internet address of the school's own connection. Nothing wider, or strangers could mark attendance.
    if (range !== 'unicast') throw bad('Enter the public internet address of the school, not an address inside the Wi-Fi such as 192.168.x.x.');
    if (bits < (net.kind() === 'ipv4' ? 24 : 48)) throw bad(net.kind() === 'ipv4' ? 'This range is too wide. Use the single address (/32), or at most /24.' : 'This range is too wide. Use /48 or smaller for IPv6.');
    return;
  }
  if (net.kind() === 'ipv4') {
    if (!['private', 'loopback'].includes(range)) throw bad('Only private IPv4 networks (10.x, 172.16-31.x, 192.168.x) can be authorized.');
    if (bits < 16) throw bad('This range is too wide. Use /16 or smaller.');
  } else {
    if (!['uniqueLocal', 'unicast', 'loopback', 'linkLocal'].includes(range)) throw bad('This IPv6 range cannot be authorized.');
    if (bits < (range === 'linkLocal' ? 10 : 48)) throw bad('This range is too wide. Use /48 or smaller for IPv6.');
  }
}

export const inCidr = (ip: string, cidr: string) => {
  const a = parseIp(ip), { net, bits } = parseCidr(cidr);
  return a.kind() === net.kind() && (a as ipaddr.IPv4).match(net as ipaddr.IPv4, bits);
};

/** Is this address on a blocked range? In the cloud everybody else may open the sign-in page. */
export async function isBlockedIp(ip: string) { await isAuthorizedIp(ip); const a = parseIp(ip); return cache!.ranges.some((r) => r.kind === 'BLOCK' && r.net.kind() === a.kind() && (a as ipaddr.IPv4).match(r.net as ipaddr.IPv4, r.bits)); }

/** Blocked ranges win over authorized ones. With nothing configured, everything is refused. */
export function evaluate(ip: string, rows: { cidr: string; kind: string }[]) {
  const hit = (kind: string) => rows.some((r) => r.kind === kind && inCidr(ip, r.cidr));
  return !!ip && !hit('BLOCK') && hit('ALLOW');
}

export async function isAuthorizedIp(ip: string) {
  if (!ip) return false;
  if (!cache || Date.now() - cache.at > 10_000) {
    const rows = await db.authorizedNetwork.findMany({ where: { enabled: true } });
    cache = { at: Date.now(), ranges: rows.map((r) => ({ ...parseCidr(r.cidr), kind: r.kind })) };
  }
  const a = parseIp(ip);
  const hit = (kind: string) => cache!.ranges.some((r) => r.kind === kind && r.net.kind() === a.kind() && (a as ipaddr.IPv4).match(r.net as ipaddr.IPv4, r.bits));
  return !hit('BLOCK') && hit('ALLOW');
}
