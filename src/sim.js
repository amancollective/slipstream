// A pretend phone, for the tests and the demo. It behaves like the plugin's
// native side (plugin/ios and plugin/android): it keeps the version to load
// next, counts launches, and rolls back when a new version doesn't call
// ready() in time. Its files live in memory.

export class SimDevice {
  constructor({ id, nativeVersion = '1.4.0', platform = 'ios', config }) {
    this.state = { deviceId: id, current: null, pending: null, rolledBack: null, attempts: 0 };
    this.nativeVersion = nativeVersion;
    this.platform = platform;
    this.config = config;
    this.disk = new Map();
    this.serving = 'public';
    const self = this;
    this.native = {
      async getState() { const s = self.state; return { deviceId: s.deviceId, platform: self.platform, nativeVersion: self.nativeVersion, current: s.current, pending: s.pending, rolledBack: s.rolledBack, directory: 'DATA', base: 'slipstream', config: self.config }; },
      async setNext({ name, bundle, version }) {
        if (!/^ss-[a-z0-9_]+$/.test(name) || !self.disk.has(`${name}/index.html`)) throw new Error('The downloaded version has no index.html');
        Object.assign(self.state, { pending: { name, bundle, version }, attempts: 0 });
        self.next = name;
      },
      async confirm() {
        const s = self.state;
        if (!s.pending || s.attempts < 1) return { applied: null };
        const applied = s.pending;
        Object.assign(s, { current: applied, pending: null, attempts: 0 });
        return { applied };
      },
      async reset() { Object.assign(self.state, { current: null, pending: null, attempts: 0 }); self.next = 'public'; },
      async clearRolledBack() { self.state.rolledBack = null; },
    };
    this.files = {
      async write(p, bytes) { self.disk.set(p, bytes); },
      async remove(name) { for (const k of [...self.disk.keys()]) if (k.startsWith(`${name}/`)) self.disk.delete(k); },
      async list() { return [...new Set([...self.disk.keys()].map((k) => k.split('/')[0]))]; },
    };
  }
  /** Starts the app, the way the native side does on launch. */
  launch() {
    const s = this.state;
    if (this.next) { this.serving = this.next; this.next = null; }
    if (s.pending) {
      if (s.attempts >= 1) return this.rollBack();
      s.attempts++;
    }
    return this.serving;
  }
  /** What happens when ready() isn't called in time. */
  rollBack() {
    const s = this.state;
    if (!s.pending) return this.serving;
    s.rolledBack = { bundle: s.pending.bundle, version: s.pending.version };
    s.pending = null;
    s.attempts = 0;
    this.serving = s.current?.name ?? 'public';
    return this.serving;
  }
  /** The version on screen: the built-in files or a downloaded one. */
  get running() { return this.serving === 'public' ? 'builtin' : (this.state.current?.name === this.serving ? this.state.current.version : this.state.pending?.name === this.serving ? this.state.pending.version : '?'); }
}
