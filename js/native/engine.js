// What game engines need beyond libc: the futex system call and a small CPU description.
// The scheduler is cooperative, so one core is reported: engines then start few worker threads.
export function installEngine(rt) {
  const { vm, machine: m, funcs } = rt, wide = m.is64;
  const FUTEX = wide ? 98 : 240;
  const queues = new Map(); // address -> waiting records
  const errno = funcs.get('__errno');
  const fail = (t, no) => { errno(t); m.i32[t.x(0) >>> 2] = no; t.setX(0, -1); };
  const wake = (addr, n) => { const q = queues.get(addr); if (!q) return 0; const w = q.splice(0, n); for (const x of w) x.woken = true; if (!q.length) queues.delete(addr); if (w.length) vm.kick(); return w.length; };
  const libcSyscall = funcs.get('syscall');
  funcs.set('syscall', function* (t) {
    if (t.x(0) !== FUTEX) { libcSyscall(t); return; }
    const addr = t.x(1), op = t.x(2) & 127, val = t.xi(3), ts = t.x(4);
    if (op === 1 || op === 10) { t.setX(0, wake(addr, val >>> 0)); return; }
    if (op !== 0 && op !== 9) { fail(t, 38); return; } // ENOSYS
    if (m.i32[addr >>> 2] !== val) { fail(t, 11); return; } // EAGAIN
    let until = Infinity;
    if (ts) {
      const i = ts >>> 2, ms = wide ? Number(m.i64[ts >>> 3]) * 1e3 + Number(m.i64[(ts >>> 3) + 1]) / 1e6 : m.i32[i] * 1e3 + m.i32[i + 1] / 1e6;
      // WAIT counts from now, WAIT_BITSET waits until a time of the monotonic or the real time clock.
      until = vm.now() + Math.max(0, op === 0 ? ms : ms - (ms > 1e11 ? Date.now() : performance.now()));
    }
    const w = { woken: false }; let q = queues.get(addr); if (!q) queues.set(addr, q = []); q.push(w);
    const v = vm.cur;
    while (!w.woken && vm.now() < until) {
      if (v?.gen) { v.cond = () => w.woken; v.until = until; yield 'block'; v.cond = null; v.until = Infinity; }
      else { vm.runThreads(2); if (until === Infinity) break; } // the main thread cannot block: a spurious wakeup is allowed
    }
    const i = q.indexOf(w); if (i >= 0) q.splice(i, 1);
    if (w.woken || until === Infinity) t.setX(0, 0); else fail(t, 110); // ETIMEDOUT
  });
  funcs.set('sched_getaffinity', t => { const set = t.x(2); m.u32[set >>> 2] = 1; t.setX(0, 0); });
  const libcSysconf = funcs.get('sysconf');
  funcs.set('sysconf', t => { const k = t.x(0); if (k === 0x60 || k === 0x61) t.setX(0, 1); else libcSysconf(t); });
  rt.cpus = 1;
}
