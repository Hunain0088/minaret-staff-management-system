import { isCloud } from '../env.js';
import { bad } from './errors.js';
import { decrypt, encrypt, hashPassword } from './crypto.js';
import { SUPER } from './permissions.js';
import { getSettings } from './settings.js';

const COMMON = ['password', 'minaret', 'pakistan', '12345678', 'qwerty', 'school', 'teacher', 'welcome', 'karachi'];
/**
 * What is stored for a password: the one-way hash that sign-in uses, and an encrypted copy that a Super Administrator can look up.
 * The school asked for the copy. It exists only on a server inside the school: in the cloud no password can ever be looked up, only reset. The password of a Super Administrator itself is never kept this way.
 */
export const storedPassword = async (pw: string, role: string) => ({ passwordHash: await hashPassword(pw), passwordEnc: role === SUPER || isCloud() ? null : encrypt(pw) });
/** Null when there is no copy, or when it was made with another server key. */
export const readPassword = (enc: string | null) => { try { return enc && decrypt(enc); } catch { return null; } };

/** The rules for every password a person types, whether an employee or an administrator chooses it. */
/** "easy" is only for the console of the server, where the owner has confirmed an easy password after a warning. Length still counts. */
export async function checkPasswordRules(pw: string, code: string, name: string, easy = false) {
  const { minPasswordLength } = (await getSettings()).security, p = pw.toLowerCase();
  if (pw.length < minPasswordLength) throw bad(`Use at least ${minPasswordLength} characters for the password.`);
  if (new Set(pw).size < 5) throw bad('Use a less repetitive password.');
  if (easy) return;
  if (p.includes(code.toLowerCase()) || name.toLowerCase().split(/\s+/).some((n) => n.length > 3 && p.includes(n))) throw bad('The password must not contain the name or Employee ID.');
  if (COMMON.some((c) => p.replace(/[^a-z0-9]/g, '').replace(/\d{0,4}$/, '') === c || p === c)) throw bad('That password is too easy to guess.');
}
