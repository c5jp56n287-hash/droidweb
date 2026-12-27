// ELF32 loader for ARM shared libraries (armeabi, armeabi-v7a): segments, dynamic symbols, REL / packed / RELR
// relocations, the ARM exception index table, DT_NEEDED and the TLS template.
export function parseElf32(u8, name) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), bad = m => { throw new Error(`dlopen failed: "${name}" ${m}`); };
  if (u8.length < 52 || dv.getUint32(0) !== 0x7f454c46) bad('has bad ELF magic');
  if (u8[4] !== 1 || dv.getUint16(18, true) !== 40) bad(`is for another instruction set (ELF machine ${dv.getUint16(18, true)}), not 32 bit ARM`);
  const u32 = o => dv.getUint32(o, true);
  const phoff = u32(28), phn = dv.getUint16(44, true), phent = dv.getUint16(42, true), segs = [];
  for (let i = 0; i < phn; i++) { const p = phoff + i * phent; segs.push({ type: u32(p), off: u32(p + 4), vaddr: u32(p + 8), filesz: u32(p + 16), memsz: u32(p + 20), flags: u32(p + 24), align: u32(p + 28) }); }
  const loads = segs.filter(s => s.type === 1); if (!loads.length) bad('has no loadable segment');
  return { u8, name, segs, loads, phoff, phn, size: Math.max(...loads.map(s => s.vaddr + s.memsz)) };
}
export function mapElf32(e, mem8, base) {
  mem8.fill(0, base, base + e.size);
  for (const s of e.loads) mem8.set(e.u8.subarray(s.off, s.off + s.filesz), base + s.vaddr);
  const dv = new DataView(mem8.buffer), u32 = a => dv.getUint32(a, true);
  const cstr = a => { let end = a; while (mem8[end]) end++; return new TextDecoder().decode(mem8.subarray(a, end)); };
  const dyn = {}, needed = [], dseg = e.segs.find(s => s.type === 2);
  if (dseg) for (let p = base + dseg.vaddr; ; p += 8) { const tag = u32(p), val = u32(p + 4); if (!tag) break; if (tag === 1) needed.push(val); else dyn[tag] = val; }
  const strtab = base + (dyn[5] || 0), symtab = base + (dyn[6] || 0);
  let nsym = 0;
  if (dyn[4]) nsym = u32(base + dyn[4] + 4);
  else if (dyn[0x6ffffef5]) { // GNU hash (32 bit bloom words)
    const h = base + dyn[0x6ffffef5], nb = u32(h), off = u32(h + 4), bs = u32(h + 8), buckets = h + 16 + bs * 4; let max = 0;
    for (let i = 0; i < nb; i++) max = Math.max(max, u32(buckets + i * 4));
    if (max < off) nsym = off; else { while (!(u32(buckets + nb * 4 + (max - off) * 4) & 1)) max++; nsym = max + 1; }
  }
  const syms = [], exports = new Map();
  for (let i = 0; i < nsym; i++) {
    const p = symtab + i * 16, st_name = u32(p), value = u32(p + 4), size = u32(p + 8), info = mem8[p + 12], shndx = dv.getUint16(p + 14, true);
    const s = { name: st_name ? cstr(strtab + st_name) : '', bind: info >> 4, type: info & 15, shndx, value, size }; syms.push(s);
    if (shndx && s.bind && s.name && s.type !== 6 && !exports.has(s.name)) exports.set(s.name, shndx === 0xfff1 ? value : base + value);
    else if (shndx && s.bind && s.type === 6) exports.set(s.name, value);
  }
  const rel = [], add = (off, info) => rel.push([off, info & 255, info >>> 8]);
  const table = (at, sz, step) => { for (let p = base + at, end = p + sz; p < end; p += step) add(u32(p), u32(p + 4)); };
  if (dyn[17]) table(dyn[17], dyn[18], 8);
  if (dyn[7]) table(dyn[7], dyn[8], 12); // RELA does not occur on ARM; addends would be ignored
  if (dyn[23]) table(dyn[23], dyn[2], dyn[20] === 7 ? 12 : 8);
  if (dyn[0x6000000f]) unpackRel(mem8.subarray(base + dyn[0x6000000f], base + dyn[0x6000000f] + dyn[0x60000010]), add);
  for (const [t, sz] of [[36, 35], [0x6fffe000, 0x6fffe001]]) if (dyn[t]) { // RELR
    let where = 0; const fix = a => dv.setUint32(a, u32(a) + base, true);
    for (let p = base + dyn[t], end = p + dyn[sz]; p < end; p += 4) {
      const v = u32(p);
      if (!(v & 1)) { where = base + v; fix(where); where += 4; }
      else { for (let i = 0, bits = v >>> 1; bits; i++, bits >>>= 1) if (bits & 1) fix(where + i * 4); where += 31 * 4; }
    }
  }
  const array = (a, sz) => { const r = []; if (a) for (let i = 0; i < sz / 4; i++) r.push(base + a + i * 4); return r; };
  const tls = e.segs.find(s => s.type === 7), exidx = e.segs.find(s => s.type === 0x70000001);
  return {
    name: e.name, base, size: e.size, syms, exports, rel,
    soname: dyn[14] ? cstr(strtab + dyn[14]) : e.name, needed: needed.map(n => cstr(strtab + n)),
    init: dyn[12] ? base + dyn[12] : 0, initArray: array(dyn[25], dyn[27]),
    tls: tls ? { image: base + tls.vaddr, filesz: tls.filesz, memsz: tls.memsz, align: tls.align || 4 } : null,
    exidx: exidx ? { at: base + exidx.vaddr, count: exidx.memsz >> 3 } : null,
    phdr: base + e.phoff, phn: e.phn, exec: e.loads.filter(s => s.flags & 1),
  };
}
// Android's packed relocation format ("APS2"): signed LEB128 groups.
function unpackRel(b, add) {
  if (b[0] !== 65 || b[1] !== 80 || b[2] !== 83 || b[3] !== 50) throw new Error('dlopen failed: unknown packed relocation format');
  let p = 4;
  const next = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); if (x & 64) r -= 2 ** s; return r; };
  let n = next(), offset = next(), info = 0;
  while (n > 0) {
    const size = next(), flags = next(), delta = flags & 2 ? next() : 0;
    if (flags & 1) info = next();
    for (let i = 0; i < size; i++, n--) { offset += flags & 2 ? delta : next(); const inf = flags & 1 ? info : next(); if (flags & 8 && !(flags & 4)) next(); add(offset >>> 0, inf >>> 0); }
  }
}
