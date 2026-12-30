import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

/**
 * A number that moves whenever something may have changed. Open pages ask for it every few seconds, and read their data again only when it has
 * moved. The answer comes from memory, so a page that is left open does not keep the database awake: in the cloud its free hours are limited.
 */
const boot = randomUUID().slice(0, 8);
let n = 0, used = 0;
export const pulse = () => `${boot}-${n}`;
export const changed = () => { n++; };
/** True when a request came lately, so that the database is awake anyway. */
export const recentlyUsed = (ms: number) => Date.now() - used < ms;
/** Requests that are sent as POST but change nothing anybody could see. */
const READS = /\/options$|\/forgot\/status$|\/reauth$/;
export const watchChanges: RequestHandler = (req, res, next) => {
  used = Date.now();
  if (req.method !== 'GET' && !READS.test(req.path)) res.on('finish', () => { if (res.statusCode < 400) changed(); });
  next();
};
