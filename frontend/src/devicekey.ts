/**
 * This browser's own key. It is made once, kept by the browser, and cannot be read or copied out of it, not even by this page.
 * It proves at sign-in, check-in and check-out that this is the approved device, without asking the person anything.
 */
export interface Challenge { challenge: string; purpose: string; origin: string; id: string | null }
type Pair = { privateKey: CryptoKey; publicKey: CryptoKey };
const open = () => new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('msms-device', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => { const db = await open(); try { return await new Promise<T>((ok, no) => { const t = db.transaction('keys', mode), r = f(t.objectStore('keys')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); } };
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/** Thrown when the browser data was cleared: the server expects a key that is not here any more. */
export class KeyMissing extends Error { constructor() { super('This browser lost its key, for example because its data was cleared. Sign out, sign in again and ask for approval.'); } }

export async function prove(c: Challenge): Promise<{ id?: string; publicKey?: string; signature: string }> {
  let pair: Pair | undefined;
  try {
    pair = await run<Pair | undefined>('readonly', (s) => s.get('key'));
    if (!pair && !c.id) {
      const made = (await crypto.subtle.generateKey(EC, false, ['sign'])) as Pair;
      // Two tabs may arrive here together: the first key saved is the one that both use.
      pair = await run('readwrite', (s) => s.add(made, 'key')).then(() => made, () => run<Pair>('readonly', (s) => s.get('key')));
      void navigator.storage?.persist?.().catch(() => {});
    }
  } catch { throw new Error('This browser cannot keep a key. Use Chrome, Edge or Safari in a normal (not private) window, then try again.'); }
  if (!pair) throw new KeyMissing();
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey), id = b64(await crypto.subtle.digest('SHA-256', spki));
  if (c.id && c.id !== id) throw new KeyMissing();
  const signature = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(`${c.purpose}|${location.origin}|${c.challenge}`)));
  return c.id ? { id, signature } : { publicKey: b64(spki), signature };
}
