// Optional password for the stored app data: PBKDF2-SHA-256 (600 000 rounds) -> AES-256-GCM. The password itself is never stored.
const te = new TextEncoder(), td = new TextDecoder(), ROUNDS = 600000;
export const canLock = !!globalThis.crypto?.subtle;
export const isLocked = d => !!d && !Array.isArray(d) && d.enc === 1;
const derive = async (pw, salt, rounds) => crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, await crypto.subtle.importKey('raw', te.encode(pw.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
/** [[path, bytes], …] <-> one buffer: header length, JSON header, bytes */
const pack = l => { const h = te.encode(JSON.stringify(l.map(([k, d]) => [k, d.length]))), o = new Uint8Array(4 + h.length + l.reduce((a, [, d]) => a + d.length, 0)); new DataView(o.buffer).setUint32(0, h.length); o.set(h, 4); let p = 4 + h.length; for (const [, d] of l) { o.set(d, p); p += d.length; } return o; };
const unpack = b => { const n = new DataView(b.buffer, b.byteOffset).getUint32(0); let p = 4 + n; return JSON.parse(td.decode(b.subarray(4, p))).map(([k, len]) => [k, b.slice(p, p += len)]); };

export const newKey = async pw => { const salt = crypto.getRandomValues(new Uint8Array(16)); return { key: await derive(pw, salt, ROUNDS), salt, rounds: ROUNDS }; };
export const seal = async (k, list) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { enc: 1, salt: k.salt, rounds: k.rounds, iv, ct: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.key, pack(list))) }; };
/** null if the password is wrong (or the data was changed) */
export const open = async (pw, d) => { const key = await derive(pw, d.salt, d.rounds); try { return { k: { key, salt: d.salt, rounds: d.rounds }, list: unpack(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.iv }, key, d.ct))) }; } catch { return null; } };
