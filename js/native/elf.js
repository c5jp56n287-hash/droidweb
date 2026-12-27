// ELF64 loader for AArch64 shared libraries: segments, dynamic symbols (counted via the GNU or SysV hash
// table), RELA / packed / RELR relocations, DT_NEEDED and the TLS template.
export function parseElf(u8, name) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), bad = m => { throw new Error(`dlopen failed: "${name}" ${m}`); };
  if (u8.length < 64 || dv.getUint32(0) !== 0x7f454c46) bad('has bad ELF magic');
  if (u8[4] !== 2 || dv.getUint16(18, true) !== 183) bad(`is for another instruction set (ELF machine ${dv.getUint16(18, true)}), only arm64-v8a runs here`);
  const u64 = o => Number(dv.getBigUint64(o, true));
  const phoff = u64(32), phn = dv.getUint16(56, true), phent = dv.getUint16(54, true), segs = [];
  for (let i = 0; i < phn; i++) { const p = phoff + i * phent; segs.push({ type: dv.getUint32(p, true), flags: dv.getUint32(p + 4, true), off: u64(p + 8), vaddr: u64(p + 16), filesz: u64(p + 32), memsz: u64(p + 40), align: u64(p + 48) }); }
  const loads = segs.filter(s => s.type === 1); if (!loads.length) bad('has no loadable segment');
  return { u8, name, segs, loads, phoff, phn, size: Math.max(...loads.map(s => s.vaddr + s.memsz)) };
}
export function mapElf(e, mem8, base) {
  mem8.fill(0, base, base + e.size);
  for (const s of e.loads) mem8.set(e.u8.subarray(s.off, s.off + s.filesz), base + s.vaddr);
  const dv = new DataView(mem8.buffer), u64 = a => Number(dv.getBigUint64(a, true));
  const cstr = a => { let end = a; while (mem8[end]) end++; return new TextDecoder().decode(mem8.subarray(a, end)); };
  const dyn = {}, needed = [], dseg = e.segs.find(s => s.type === 2);
  if (dseg) for (let p = base + dseg.vaddr; ; p += 16) { const tag = u64(p), val = u64(p + 8); if (!tag) break; if (tag === 1) needed.push(val); else dyn[tag] = val; }
  const strtab = base + (dyn[5] || 0), symtab = base + (dyn[6] || 0);
  let nsym = 0;
  if (dyn[4]) nsym = dv.getUint32(base + dyn[4] + 4, true);
  else if (dyn[0x6ffffef5]) { // GNU hash: the highest chain entry gives the symbol count
    const h = base + dyn[0x6ffffef5], nb = dv.getUint32(h, true), off = dv.getUint32(h + 4, true), bs = dv.getUint32(h + 8, true), buckets = h + 16 + bs * 8; let max = 0;
    for (let i = 0; i < nb; i++) max = Math.max(max, dv.getUint32(buckets + i * 4, true));
    if (max < off) nsym = off; else { while (!(dv.getUint32(buckets + nb * 4 + (max - off) * 4, true) & 1)) max++; nsym = max + 1; }
  }
  const syms = [], exports = new Map();
  for (let i = 0; i < nsym; i++) {
    const p = symtab + i * 24, st_name = dv.getUint32(p, true), info = mem8[p + 4], shndx = dv.getUint16(p + 6, true), value = u64(p + 8), size = u64(p + 16);
    const s = { name: st_name ? cstr(strtab + st_name) : '', bind: info >> 4, type: info & 15, shndx, value, size }; syms.push(s);
    if (shndx && s.bind && s.name && s.type !== 6 && !exports.has(s.name)) exports.set(s.name, shndx === 0xfff1 ? value : base + value);
    else if (shndx && s.bind && s.type === 6) exports.set(s.name, value);
  }
  const rela = [];
  const table = (at, sz) => { for (let p = base + at, end = p + sz; p < end; p += 24) rela.push([u64(p), dv.getUint32(p + 8, true), dv.getUint32(p + 12, true), Number(dv.getBigInt64(p + 16, true))]); };
  if (dyn[7]) table(dyn[7], dyn[8]);
  if (dyn[23]) table(dyn[23], dyn[2]);
  if (dyn[0x60000011]) unpackRelocs(mem8.subarray(base + dyn[0x60000011], base + dyn[0x60000011] + dyn[0x60000012]), rela);
  for (const [t, sz] of [[36, 35], [0x6fffe000, 0x6fffe001]]) if (dyn[t]) { // RELR
    let where = 0; const add = a => dv.setBigUint64(a, dv.getBigUint64(a, true) + BigInt(base), true);
    for (let p = base + dyn[t], end = p + dyn[sz]; p < end; p += 8) {
      const v = dv.getBigUint64(p, true);
      if (!(v & 1n)) { where = base + Number(v); add(where); where += 8; }
      else { let bits = v >> 1n; for (let i = 0; bits; i++, bits >>= 1n) if (bits & 1n) add(where + i * 8); where += 63 * 8; }
    }
  }
  const array = (a, sz) => { const r = []; if (a) for (let i = 0; i < sz / 8; i++) r.push(base + a + i * 8); return r; };
  const tls = e.segs.find(s => s.type === 7), eh = e.segs.find(s => s.type === 0x6474e550);
  return {
    name: e.name, base, size: e.size, syms, exports, rela, eh,
    soname: dyn[14] ? cstr(strtab + dyn[14]) : e.name, needed: needed.map(n => cstr(strtab + n)),
    init: dyn[12] ? base + dyn[12] : 0, initArray: array(dyn[25], dyn[27]),
    tls: tls ? { image: base + tls.vaddr, filesz: tls.filesz, memsz: tls.memsz, align: tls.align || 8 } : null,
    phdr: base + e.phoff, phn: e.phn, exec: e.loads.filter(s => s.flags & 1),
  };
}
// Android's packed relocation format ("APS2"): signed LEB128 groups.
function unpackRelocs(b, out) {
  if (b[0] !== 65 || b[1] !== 80 || b[2] !== 83 || b[3] !== 50) throw new Error('dlopen failed: unknown packed relocation format');
  let p = 4;
  const next = () => { let r = 0n, s = 0n, x; do { x = b[p++]; r |= BigInt(x & 127) << s; s += 7n; } while (x & 128); if (x & 64) r |= -1n << s; return Number(BigInt.asIntN(64, r)); };
  let n = next(), offset = next(), info = 0, addend = 0;
  while (n > 0) {
    const size = next(), flags = next(), delta = flags & 2 ? next() : 0;
    if (flags & 1) info = next(); if (flags & 8 && flags & 4) addend += next(); else if (!(flags & 8)) addend = 0;
    for (let i = 0; i < size; i++, n--) {
      offset += flags & 2 ? delta : next(); const inf = flags & 1 ? info : next(); if (flags & 8 && !(flags & 4)) addend += next();
      const big = BigInt.asUintN(64, BigInt(inf)); out.push([offset, Number(big & 0xffffffffn), Number(big >> 32n), addend]);
    }
  }
}
