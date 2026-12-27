// The JavaScript half of the layer for apps made for newer Android versions (the Java half is web/sys/classes5.dex).
import { Axml, XmlState } from './res.js';

export const MAX_SDK = 34; // the newest minSdkVersion that may be installed
const RELEASE = { 24: '7.0', 25: '7.1', 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12', 33: '13', 34: '14' };

// minSdkVersion from the binary manifest (Android 6 does not keep it in ApplicationInfo)
export function manifestMinSdk(bytes) {
  try {
    const x = new Axml(bytes.slice()), s = new XmlState(x);
    while (s.next() !== 1) {
      if (s.t !== 2 || x.s.get(s.i(s.b + 4)) !== 'uses-sdk') continue;
      for (let i = 0; i < s.n; i++) if (s.ares(i) === 0x0101020c) { const a = s.attr(i); return a.type === 3 ? MAX_SDK + 1 : a.data; }
      return 1;
    }
  } catch { }
  return 1;
}

export function installCompat(vm) {
  // Apps that run on Android 6 keep seeing API 23; newer ones see exactly what they demand, so that
  // they take as few newer code paths as possible.
  vm.setSdk = min => {
    const sdk = min > 23 ? min : 23; vm.sdk = sdk; if (sdk === 23) return;
    const V = 'android/os/Build$VERSION';
    vm.sset(V, 'SDK_INT', sdk); vm.sset(V, 'SDK', String(sdk)); vm.sset(V, 'RELEASE', RELEASE[sdk] || '14'); vm.sset(V, 'RESOURCES_SDK_INT', sdk);
    if (vm.sysProps) Object.assign(vm.sysProps, { 'ro.build.version.sdk': String(sdk), 'ro.build.version.release': RELEASE[sdk] || '14' });
    if (vm.sysCfg) vm.sysCfg.sdk = sdk; for (const r of vm.assets || []) r.deref()?.setCfg({ sdk });
  };
  vm.register('droidweb/patch/android/app/Notification$Builder', { I_init: (b, context) => { vm.findMethod(b.cls, '<init>(Landroid/content/Context;)V').fn(b, context); } });
  lifecycle(vm);
  const REG = 'android/app/SystemServiceRegistry', S = 'droidweb/Services';
  vm.register(REG, {
    getSystemService: { wrap: orig => (context, name) => orig(context, name) || vm.scall(S, 'get(Ljava/lang/String;)Ljava/lang/Object;', name) },
    getSystemServiceName: { wrap: orig => cls => orig(cls) || vm.scall(S, 'name(Ljava/lang/Class;)Ljava/lang/String;', cls) },
  });
  // Google's client library says in a dialog that Play services are missing. Its button would open the Play Store, which does not
  // exist here, and the app then waits forever; the button therefore also cancels the dialog, as the back key does, and apps go on.
  vm.register('com/android/internal/app/AlertController$ButtonHandler', { handleMessage: { wrap: orig => (h, msg) => {
    const what = vm.get(msg, 'what'), l = vm.get(msg, 'obj'), r = orig(h, msg); if (what < 0 && l && l.cls?.name?.startsWith('Lcom/google/android/gms/common/')) { const d = vm.call(vm.get(h, 'mDialog'), 'get()Ljava/lang/Object;'); if (d) vm.call(d, 'cancel()V'); } return r; } } });
  vm.register('android/graphics/drawable/Drawable', { 'createFromXmlInner(Landroid/content/res/Resources;Lorg/xmlpull/v1/XmlPullParser;Landroid/util/AttributeSet;Landroid/content/res/Resources$Theme;)Landroid/graphics/drawable/Drawable;': { wrap: orig => (r, parser, attrs, theme) => {
    if (vm.call(parser, 'getName()Ljava/lang/String;') !== 'adaptive-icon') return orig(r, parser, attrs, theme);
    return vm.scall('android/graphics/drawable/AdaptiveIconDrawable', 'createFromXmlAdaptive(Landroid/content/res/Resources;Lorg/xmlpull/v1/XmlPullParser;Landroid/util/AttributeSet;Landroid/content/res/Resources$Theme;)Landroid/graphics/drawable/Drawable;', r, parser, attrs, theme);
  } } });
}

// Android 10 lifecycle callbacks: per-activity registration and the Pre.../Post... events. androidx.lifecycle
// relies on them on API 29 and newer, so without them nothing would ever be "created" or "resumed".
function lifecycle(vm) {
  const own = new WeakMap(), A = 'droidweb/patch/android/app/Activity';
  vm.register(A, {
    registerActivityLifecycleCallbacks: (a, c) => { let l = own.get(a); if (!l) own.set(a, l = []); l.push(c); },
    unregisterActivityLifecycleCallbacks: (a, c) => { const l = own.get(a), i = l ? l.indexOf(c) : -1; if (i >= 0) l.splice(i, 1); },
  });
  const appCallbacks = a => { const app = vm.get(a, 'mApplication'); if (!app) return []; const l = vm.get(app, 'mActivityLifecycleCallbacks'), n = vm.call(l, 'size()I'); return Array.from({ length: n }, (_, i) => vm.call(l, 'get(I)Ljava/lang/Object;', i)); };
  const send = (list, name, a, extra) => { for (const c of [...list]) { const sig = name + (extra === undefined ? '(Landroid/app/Activity;)V' : '(Landroid/app/Activity;Landroid/os/Bundle;)V'); if (!vm.findMethod(c.cls, sig)) continue; if (extra === undefined) vm.call(c, sig, a); else vm.call(c, sig, a, extra); } };
  const stage = (word, pre, bundle) => ({ wrap: orig => (a, ...args) => {
    if (!(vm.sdk >= 29)) return orig(a, ...args);
    const extra = bundle ? args[0] : undefined;
    if (pre) send([...appCallbacks(a), ...own.get(a) || []], 'onActivityPre' + word, a, extra);
    const r = orig(a, ...args);
    send(own.get(a) || [], 'onActivity' + word, a, extra);
    send([...appCallbacks(a), ...own.get(a) || []], 'onActivityPost' + word, a, extra);
    return r;
  } });
  vm.register('android/app/Activity', { 'performCreate(Landroid/os/Bundle;)V': stage('Created', true, true), 'performStart()V': stage('Started', true), 'performResume()V': stage('Resumed', true),
    'performPause()V': stage('Paused', true), 'performStop()V': stage('Stopped', true), 'performDestroy()V': stage('Destroyed', true) });
}
