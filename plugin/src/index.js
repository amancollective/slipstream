// The Slipstream plugin for Capacitor. In your app:
//
//   import { Slipstream } from 'slipstream-capacitor';
//   Slipstream.ready();          // once your app has started properly
//   Slipstream.sync();           // check for an update, e.g. on start and on resume
//
// Updates download in the background and load on the next launch.
import { registerPlugin, Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { Updater } from './core.js';
import { toBase64 } from './sign.js';

const Native = registerPlugin('Slipstream');

function capacitorFiles(st) {
  const directory = st.directory, base = st.base;
  return {
    async write(path, bytes) { await Filesystem.writeFile({ path: `${base}/${path}`, data: toBase64(bytes), directory, recursive: true }); },
    async remove(name) { try { await Filesystem.rmdir({ path: `${base}/${name}`, directory, recursive: true }); } catch { /* not there */ } },
    async list() { try { return (await Filesystem.readdir({ path: base, directory })).files.map((f) => (typeof f === 'string' ? f : f.name)); } catch { return []; } },
  };
}

let updater = null;
async function get() {
  if (updater) return updater;
  const st = await Native.getState();
  updater = new Updater({ native: Native, files: capacitorFiles(st), config: st.config });
  return updater;
}

export const Slipstream = {
  /** Checks for an update and downloads it. Resolves to { status, version }. */
  async sync() { if (!Capacitor.isNativePlatform()) return { status: 'web' }; return (await get()).sync(); },
  /** Says the app started properly on this version. Call it once, early. */
  async ready() { if (!Capacitor.isNativePlatform()) return { version: 'web' }; return (await get()).ready(); },
  /** The version running now, the one waiting for the next launch, and this device's id. */
  async state() { if (!Capacitor.isNativePlatform()) return { platform: 'web' }; const s = await Native.getState(); return { current: s.current, pending: s.pending, nativeVersion: s.nativeVersion, channel: s.config?.channel || 'production' }; },
  /** Goes back to the files built into the app on the next launch. */
  async reset() { if (!Capacitor.isNativePlatform()) return; await Native.reset(); },
};
export { Updater };
