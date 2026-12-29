/** Answers "which address has minaret.local?" on the school network, so phones and computers find the server by name without any router setup. */
import mdns from 'multicast-dns';
import { lans, sameNet, type Lan } from './lan.js';

export function announce(hostname: string, log: (m: string) => void) {
  if (!hostname.endsWith('.local')) return { refresh() {}, stop() {} };
  const open = new Map<string, mdns.MulticastDNS>(), name = hostname.toLowerCase();
  const answer = (lan: Lan, ttl: number, flush: boolean) => ({ name: hostname, type: 'A' as const, ttl, data: lan.address, flush });
  const listen = (lan: Lan) => {
    // bind 0.0.0.0: Windows itself also listens on this port, and both may do so.
    const m = mdns({ interface: lan.address, bind: '0.0.0.0', reuseAddr: true, loopback: true } as never);
    m.on('error', (e) => { log(`Name service on ${lan.address}: ${e.message}`); open.delete(lan.address); m.destroy(); });
    m.on('query', (q, from) => {
      if (!sameNet(from.address, lan)) return;
      const asked = (q.questions ?? []).filter((x) => x.name.toLowerCase() === name && ['A', 'AAAA', 'ANY'].includes(x.type));
      if (!asked.length) return;
      // Android asks from an ordinary port and waits for a direct answer; everyone else hears the shared one.
      const direct = from.port !== 5353, ttl = direct ? 10 : 120, wantsA = asked.some((x) => x.type !== 'AAAA');
      // "Only an IPv4 address exists" spares phones a wait of several seconds for an IPv6 answer.
      const only4 = { name: hostname, type: 'NSEC', ttl, flush: !direct, data: { nextDomain: hostname, rrtypes: ['A'] } };
      const res = { ...(direct ? { id: q.id, questions: asked } : {}), answers: wantsA ? [answer(lan, ttl, !direct)] : [only4], additionals: wantsA ? [only4] : [answer(lan, ttl, !direct)] };
      m.respond(res as never, (direct ? from : undefined) as never);
    });
    m.on('ready', () => m.respond({ answers: [answer(lan, 120, true)] } as never));
    open.set(lan.address, m);
  };
  const refresh = () => { const now = lans(); for (const [a, m] of open) if (!now.some((l) => l.address === a)) { m.destroy(); open.delete(a); } for (const l of now) if (!open.has(l.address)) listen(l); };
  refresh();
  return { refresh, stop: () => { for (const m of open.values()) m.destroy(); open.clear(); } };
}
