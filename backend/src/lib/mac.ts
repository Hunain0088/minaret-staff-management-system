/**
 * Finds the hardware (MAC) address behind an IP address. A web page cannot read it, so the server looks in its own network table,
 * which the operating system fills for every device it exchanges packets with on the same network.
 * It is a useful extra check, never proof on its own: a MAC address can be copied. The device credential remains the real proof.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import type { Request } from 'express';
import { db, type Tx } from '../db.js';
import { env, isCloud, isTest } from '../env.js';
import type { Device } from '../generated/prisma/client.js';
import { notify, notifyAdmins, security } from './audit.js';
import { now } from './clock.js';
import { AppError } from './errors.js';
import { getSettings } from './settings.js';

/** The computer the server itself runs on has no entry in its own table. */
export const SERVER = 'SERVER';
export const normalizeMac = (m: string) => { const h = m.toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 && !/^(0{12}|f{12})$/.test(h) ? h.match(/../g)!.join(':').toUpperCase() : null; };
/** Phones make up an address for each Wi-Fi network ("private address"). It stays the same unless set to rotate. */
export const isPrivateMac = (m: string | null) => !!m && m !== SERVER && /^.[26AE]/.test(m);

/** Linux: /proc/net/arp. Entries without the "complete" flag have no usable address. */
export function fromProc(text: string, ip: string) { for (const l of text.split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[0] === ip && (parseInt(c[2], 16) & 2)) return normalizeMac(c[3]); } return null; }
/** Windows: "arp -a". Only the line of this address counts; the words around it depend on the language of Windows. */
export function fromArp(text: string, ip: string) { for (const l of text.split(/\r?\n/)) { const c = l.trim().split(/\s+/); if (c[0] === ip && c[1] && /^([0-9a-f]{2}-){5}[0-9a-f]{2}$/i.test(c[1])) return normalizeMac(c[1]); } return null; }

let fake: ((ip: string) => string | null) | null = null;
export function setTestMac(f: typeof fake) { if (!isTest) throw new Error('Only in automated tests'); fake = f; }

let table: { at: number; text: Promise<string> } | null = null, next: Promise<string> | null = null;
function arpTable(fresh = false): Promise<string> {
  if (!fresh && table && Date.now() - table.at < 1000) return table.text;
  if (next) return next;
  const arp = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'arp.exe');
  const text = new Promise<string>((ok, no) => execFile(arp, ['-a'], { windowsHide: true, timeout: 4000, maxBuffer: 4 << 20 }, (e, out) => (e ? no(e) : ok(out)))).finally(() => { next = null; });
  text.catch(() => { table = null; }); next = text; table = { at: Date.now(), text };
  return text;
}
export async function macOf(ip: string): Promise<string | null> {
  if (isCloud()) return null;
  if (fake) return fake(ip);
  if (!ip) return null;
  if (ip === '::1' || ip.startsWith('127.') || ip === env.SERVER_ADDRESS || Object.values(networkInterfaces()).some((l) => l?.some((a) => a.address === ip))) return SERVER;
  if (!/^\d+(\.\d+){3}$/.test(ip)) return null;
  try {
    if (process.platform !== 'win32') return fromProc(await readFile(env.ARP_TABLE, 'utf8'), ip);
    // One look at the whole table serves everybody who arrives within a second. Somebody not in it yet gets a fresh look.
    return fromArp(await arpTable(), ip) ?? fromArp(await arpTable(true), ip);
  } catch { return null; }
}

/** Another account already uses this computer or phone. It is known by its MAC address, or by its IP address when there is none. */
export async function takenBy(userId: string, address: { mac: string | null; ip: string }, tokens: string[] = []) {
  if (!(await getSettings()).security.oneAccountPerDevice) return null;
  // A whole school shares one internet address, so there the browser itself tells: it still holds the secret of the other account.
  if (isCloud()) return tokens.length ? db.device.findFirst({ where: { userId: { not: userId }, status: { in: ['APPROVED', 'ACTIVE'] }, tokenHash: { in: tokens } }, include: { user: { include: { employee: true } } } }) : null;
  return db.device.findFirst({ where: { userId: { not: userId }, status: { in: ['APPROVED', 'ACTIVE'] }, ...(address.mac ? { macAddress: address.mac } : { ipAddress: address.ip }) }, include: { user: { include: { employee: true } } } });
}
/** The address a device had until now goes to its history, so that it can still be looked up later. */
export async function keepAddress(tx: Tx, d: Pick<Device, 'id' | 'macAddress' | 'ipAddress' | 'addressSetAt'>, decidedById?: string) {
  if (d.macAddress || d.ipAddress) await tx.deviceAddress.create({ data: { deviceId: d.id, macAddress: d.macAddress, ipAddress: d.ipAddress, since: d.addressSetAt, until: now(), decidedById } });
}
/** Is this the address the device was registered with? */
export async function addressChanged(req: Request, d: Pick<Device, 'macAddress' | 'ipAddress'>) {
  const mode = (await getSettings()).security.addressCheck, mac = await macOf(req.clientIp);
  return { mac, changed: mode !== 'OFF' && !!mac && !!d.macAddress && (mac !== d.macAddress || (mode === 'MAC_IP' && mac !== SERVER && req.clientIp !== d.ipAddress)) };
}

const seen = new Map<string, number>();
/**
 * Refuses a device whose hardware address (and, if chosen, IP address) is not the one it was registered with.
 * "bind" stores the address of a device that has none yet; it may only be set after the device credential was verified.
 */
export async function checkAddress(req: Request, d: Pick<Device, 'id' | 'userId' | 'label' | 'macAddress' | 'ipAddress' | 'addressSetAt'>, bind = false) {
  const mode = (await getSettings()).security.addressCheck;
  if (mode === 'OFF') return;
  const mac = await macOf(req.clientIp);
  if (!d.macAddress) {
    if (!bind) return;
    if (!mac) throw new AppError(403, 'ADDRESS_UNREADABLE', 'The server could not read the Wi-Fi address of this device, so it cannot be registered. Tell administration.');
    await db.device.update({ where: { id: d.id }, data: { macAddress: mac, ipAddress: req.clientIp, addressSetAt: now() } });
    await security(req, 'DEVICE_REGISTERED', { userId: d.userId, detail: { deviceId: d.id, cause: 'Wi-Fi address recorded', mac } });
    return;
  }
  const wrongMac = mac !== d.macAddress, wrongIp = mode === 'MAC_IP' && mac !== SERVER && req.clientIp !== d.ipAddress;
  if (!wrongMac && !wrongIp) { if (bind && req.clientIp !== d.ipAddress) { await keepAddress(db, d); await db.device.update({ where: { id: d.id }, data: { ipAddress: req.clientIp, addressSetAt: now() } }); } return; }
  await security(req, 'UNAUTHORIZED_DEVICE_ATTEMPT', { result: 'BLOCKED', severity: 'WARNING', userId: d.userId, detail: { deviceId: d.id, cause: wrongMac ? (mac ? 'Different Wi-Fi (MAC) address' : 'Wi-Fi (MAC) address could not be read') : 'Different IP address', seenMac: mac, registeredMac: d.macAddress, registeredIp: d.ipAddress } });
  if (now().getTime() - (seen.get(d.id) ?? 0) > 10 * 60_000) {
    seen.set(d.id, now().getTime());
    await notifyAdmins('devices.manage', { type: 'UNAUTHORIZED_ACCESS', title: 'Sign-in blocked: different address', body: `The address of "${d.label}" is not the registered one. When the employee signs in again, you can approve or reject the new address.`, link: '/admin/devices' }, undefined, d.userId);
    await notify(d.userId, { type: 'UNAUTHORIZED_ACCESS', title: 'Sign-in blocked: different address', body: 'Your account was used from a device with a different Wi-Fi address.', link: '/me/security' });
  }
  throw new AppError(403, 'DEVICE_ADDRESS', wrongMac ? 'The Wi-Fi address of this device is not the one registered for this account. Sign in again to ask for approval.' : 'The IP address of this device is not the one registered for this account. Sign in again to ask for approval.');
}
