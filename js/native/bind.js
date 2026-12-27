// Turns a JavaScript function and a C signature into a host function for one ABI (see machine.js).
// arm64: integers in x0..x7, floats in s0..s7/d0..d7, the rest on the stack.
// 32 bit ARM (AAPCS base, soft float): everything in r0..r3 and on the stack, 64 bit values in even word pairs.
export function bindHost(vm, m, sig, fn) {
  const ret = sig[0], args = sig.slice(2, -1); let get;
  if (m.is64) {
    let ni = 0, nf = 0, ns = 0;
    get = [...args].map(c => {
      if (c === 'f' || c === 'd') return nf < 8 ? `t.${c === 'f' ? 's' : 'd'}(${nf++})` : `t.m.${c === 'f' ? 'f32' : 'f64'}[(t.spReg+${8 * ns++})${c === 'f' ? '>>2' : '>>3'}]`;
      if (ni >= 8) { const at = `(t.spReg+${8 * ns++})`; return c === 'l' || c === 'L' ? `t.m.i64[${at}>>3]` : c === 'i' ? `t.m.i32[${at}>>2]` : `t.m.u32[${at}>>2]`; }
      return c === 'i' ? `t.xi(${ni++})` : c === 'l' || c === 'L' ? `t.x64(${ni++})` : `t.x(${ni++})`;
    });
  } else {
    let n = 0;
    get = [...args].map(c => {
      if (c === 'l' || c === 'd') { n = n + 1 & ~1; const r = c === 'l' ? `t.ll(${n})` : `t.dw(${n})`; n += 2; return r; }
      return c === 'f' ? `t.fw(${n++})` : c === 'i' ? `t.xi(${n++})` : c === 'L' ? `BigInt(t.xi(${n++}))` : `t.x(${n++})`;
    });
  }
  const call = `fn(${[...get, 't']})`;
  const store = r => ret === 'v' ? `${r};` : ret === 'd' ? `t.setD(0,${r});` : ret === 'f' ? `t.setS(0,${r});` : ret === 'L' && !m.is64 ? `t.setX(0,Number(BigInt.asIntN(32,BigInt(${r}))));` : `t.setX(0,${r});`;
  return fn.constructor.name === 'GeneratorFunction' ? vm.fun(['fn'], `return function*(t){const r=yield* ${call};${ret === 'v' ? '' : store('r')}}`)(fn) : vm.fun(['fn'], `return function(t){${store(call)}}`)(fn);
}
