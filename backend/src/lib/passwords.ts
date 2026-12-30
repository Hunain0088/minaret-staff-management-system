import { isCloud } from '../env.js';
import { bad } from './errors.js';
import { decrypt, encrypt, hashPassword } from './crypto.js';
import { SUPER } from './permissions.js';
import { getSettings } from './settings.js';

const COMMON = ['password', 'minaret', 'pakistan', '12345678', 'qwerty', 'school', 'teacher', 'welcome', 'karachi'];
/**
 * What is stored for a password: the one-way hash that sign-in uses, and an encrypted copy that a Super Administrator can look up.
 * The school asked for the copy. A server inside the school always keeps it. In the cloud it is kept only while a Super Administrator has switched it on, and switching it off erases every copy.
 * The password of a Super Administrator itself is never kept this way.
 */
export const passwordsSeen = async () => !isCloud() || (await getSettings()).security.seePasswords;
export const storedPassword = async (pw: string, role: string) => ({ passwordHash: await hashPassword(pw), passwordEnc: role !== SUPER && (await passwordsSeen()) ? encrypt(pw) : null });
/** Null when there is no copy, or when it was made with another server key. */
export const readPassword = (enc: string | null) => { try { return enc && decrypt(enc); } catch { return null; } };

/** Everybody knows the names of the staff, and the name is also what people sign in with. So a name may be part of a password, but never all of it. */
const EXTRA = 3, OBVIOUS = ['123', '1234', '12345', '123456', '321', '000', '111'];
function onlyName(p: string, name: string) {
  const words = name.toLowerCase().split(/\s+/).filter((n) => n.length > 2).sort((a, b) => b.length - a.length), rest = words.reduce((r, n) => r.replaceAll(n, ''), p).replace(/[^\p{L}\p{N}]/gu, '');
  return words.some((n) => p.includes(n)) && (rest.length < EXTRA || OBVIOUS.includes(rest));
}
/** The rules for every password a person types, whether an employee or an administrator chooses it. "strict" is for Super Administrators, whose account opens everything: no name at all. */
/** "easy" is only for the console of the server, where the owner has confirmed an easy password after a warning. Length still counts. */
export async function checkPasswordRules(pw: string, code: string, name: string, { easy = false, strict = false } = {}) {
  const { minPasswordLength } = (await getSettings()).security, p = pw.toLowerCase();
  if (pw.length < minPasswordLength) throw bad(`Use at least ${minPasswordLength} characters for the password.`);
  if (new Set(pw).size < 5) throw bad('Use a less repetitive password.');
  if (easy) return;
  if (p.includes(code.toLowerCase())) throw bad('The password must not contain the Employee ID.');
  if (strict && name.toLowerCase().split(/\s+/).some((n) => n.length > 3 && p.includes(n))) throw bad('The password of a Super Administrator must not contain the name.');
  if (onlyName(p, name)) throw bad(`The name alone is too easy to guess. Add at least ${EXTRA} more letters or numbers, not 123.`);
  if (COMMON.some((c) => p.replace(/[^a-z0-9]/g, '').replace(/\d{0,4}$/, '') === c || p === c)) throw bad('That password is too easy to guess.');
}
