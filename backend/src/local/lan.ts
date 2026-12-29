import { networkInterfaces } from 'node:os';
import ipaddr from 'ipaddr.js';

export interface Lan { name: string; address: string; netmask: string; mac: string }
/** Adapters made by virtual machines, containers and VPNs. Phones cannot reach the server through them. */
const VIRTUAL = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|^br-|^veth|tailscale|zerotier|wireguard|openvpn|\btap\b|\btun\b|loopback|bluetooth/i;
const PHYSICAL = /wi-?fi|wlan|wireless|ethernet|^en|^eth/i;

/** Private IPv4 addresses of this computer on real networks, the most likely one first. */
export function lans(): Lan[] {
  let all: ReturnType<typeof networkInterfaces> = {}; try { all = networkInterfaces(); } catch { /* no usable network at this moment */ }
  return Object.entries(all).flatMap(([name, l]) => (l ?? []).filter((a) => a.family === 'IPv4' && !a.internal && ipaddr.parse(a.address).range() === 'private' && !VIRTUAL.test(name)).map((a) => ({ name, address: a.address, netmask: a.netmask, mac: a.mac })))
    .sort((a, b) => Number(PHYSICAL.test(b.name)) - Number(PHYSICAL.test(a.name)));
}
export const primary = (): Lan | undefined => lans()[0];
/** The network of an address, never wider than /16. */
export function subnet(l: Lan) {
  const bits = Math.max(16, ipaddr.IPv4.parse(l.netmask).prefixLengthFromSubnetMask() ?? 24);
  return `${ipaddr.IPv4.networkAddressFromCIDR(`${l.address}/${bits}`)}/${bits}`;
}
export const sameNet = (ip: string, l: Lan) => { try { return ipaddr.IPv4.parse(ip).match(ipaddr.IPv4.parseCIDR(subnet(l))); } catch { return false; } };
