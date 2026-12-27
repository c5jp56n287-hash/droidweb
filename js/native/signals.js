// Signals one thread sends another (pthread_kill, tgkill), as garbage collectors use them to stop the world.
// Threads are green, so the target is parked in a host call: its handler runs on a helper thread that has the
// target's identity and continues the target's stack below a copy of its registers, where a conservative
// collector looks for roots. sigsuspend in the handler waits for the next signal to that thread.
import { NativeError } from './machine.js';
import { bindHost } from './bind.js';

export function installSignals(rt) {
  const m = rt.machine, vm = rt.vm, def = (name, sig, fn) => { rt.funcs.set(name, bindHost(vm, m, sig, fn)); }, handlers = new Map(), pending = new WeakMap(), HANDLER = m.is64 ? 8 : 0;
  const state = t => { let s = pending.get(t); if (!s) pending.set(t, s = { count: 0, waiting: false }); return s; };
  def('sigaction', 'i(ipp)', (sig, act, old) => {
    if (old) m.setPtr(old + HANDLER, handlers.get(sig) || 0);
    if (act) handlers.set(sig, m.getPtr(act + HANDLER));
    return 0;
  });
  for (const n of ['signal', 'bsd_signal']) def(n, 'p(ip)', (sig, fn) => { const old = handlers.get(sig) || 0; handlers.set(sig, fn); return old; });
  const deliver = (target, sig) => {
    if (!sig) return 0;
    const fn = handlers.get(sig);
    if (!fn || fn === 1) { if (fn === 1) return 0; throw new NativeError(`signal ${sig} without a handler`); }
    const s = state(target); s.count++; vm.kick();
    if (s.waiting) return 0; // the handler that is waiting for it goes on
    target.initTls();
    const h = m.newThread(1 << 12), own = h.tp;
    h.tp = target.tp; h.initRegs(target.tp); h.tlsDone = target.tlsDone; h.specific = target.specific ||= new Map(); h.main = target;
    let sp = (target.depth ? target.spReg : target.sp) - 0x8000; // well below what the target itself may still use for nested calls
    m.u8.copyWithin(sp, target.ctx, target.ctx + 256); h.sp = sp - 16 & ~15;
    const info = m.calloc(256);
    rt.spawn(h, (function* () {
      try { yield* h.call(fn, [sig, info, info + 128]); }
      finally { m.free(info); h.tp = own; h.dispose(); }
    })(), `signal-${sig}`);
    return 0;
  };
  const threadBy = pred => { for (const t of rt.threads.values()) if (!t.main && pred(t)) return t; return null; };
  def('pthread_kill', 'i(pi)', (h, sig) => { const t = threadBy(t => t.tp === h); return t ? deliver(t, sig) : 3; });
  def('tgkill', 'i(iii)', (pid, tid, sig, self) => { const t = threadBy(t => rt.tid(t) === tid); if (!t) throw new NativeError(`tgkill: signal ${sig}`); return deliver(t, sig); });
  def('sigsuspend', 'i(p)', function* (set, t) {
    const s = state(t.main || t), seen = s.count, v = vm.cur;
    s.waiting = true; while (s.count === seen) { v.cond = () => s.count !== seen; v.until = Infinity; yield 'block'; v.cond = null; }
    s.waiting = false; return -1;
  });
}
