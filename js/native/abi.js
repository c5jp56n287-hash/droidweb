// Which instruction set an app runs with: its 64 bit libraries if it has them, else armeabi-v7a, else armeabi.
export const ABIS = ['arm64-v8a', 'armeabi-v7a', 'armeabi'];
export const libDir = abi => abi === 'arm64-v8a' ? 'arm64' : 'arm';
export function libAbis(zip) { const r = new Set(); for (const n of zip?.names() || []) { const x = /^lib\/([^/]+)\/.+\.so$/.exec(n); if (x) r.add(x[1]); } return [...r]; }
// The process ABI of an app. `force` is a test switch (vm.forceAbi, localStorage "droidweb.abi" or ?abi= in the URL).
export function appAbi(zip, force) {
  const have = libAbis(zip);
  if (force && have.includes(force) && ABIS.includes(force)) return force;
  return ABIS.find(a => have.includes(a)) || 'arm64-v8a';
}
function forced(vm) {
  if (vm.forceAbi) return vm.forceAbi;
  try { return new URLSearchParams(globalThis.location?.search || '').get('abi') || globalThis.localStorage?.getItem('droidweb.abi') || null; } catch { return null; }
}
// Called when an app starts: everything Java code can ask about the process then agrees with its ABI.
export function applyAbi(vm, zip, appInfo, name) {
  const abi = vm.abi = appAbi(zip, forced(vm)), wide = abi === 'arm64-v8a', list = wide ? ['arm64-v8a'] : abi === 'armeabi-v7a' ? ['armeabi-v7a', 'armeabi'] : ['armeabi'];
  if (appInfo) { vm.set(appInfo, 'nativeLibraryDir', `/data/app/${name}/lib/${libDir(abi)}`); vm.set(appInfo, 'primaryCpuAbi', abi); }
  if (wide && !vm.abiChanged) return abi; // the defaults of the device
  vm.abiChanged = true;
  const props = { 'ro.product.cpu.abi': list[0], 'ro.product.cpu.abi2': list[1] || '', 'ro.product.cpu.abilist': list.join(), 'ro.product.cpu.abilist32': wide ? '' : list.join(), 'ro.product.cpu.abilist64': wide ? list.join() : '' };
  for (const k in props) vm.setProp(k, props[k]);
  const B = 'android/os/Build';
  vm.init(vm.cls(B));
  for (const [f, v] of [['SUPPORTED_ABIS', list], ['SUPPORTED_32_BIT_ABIS', wide ? [] : list], ['SUPPORTED_64_BIT_ABIS', wide ? list : []]]) vm.sset(B, f, vm.strs(v));
  vm.sset(B, 'CPU_ABI', list[0]); vm.sset(B, 'CPU_ABI2', list[1] || '');
  vm.scall('java/lang/System', 'setProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;', 'os.arch', wide ? 'aarch64' : 'armv7l');
  return abi;
}
