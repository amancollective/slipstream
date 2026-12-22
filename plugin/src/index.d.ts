export interface SyncResult {
  /** downloaded: a new version loads on the next launch. pending: one is already waiting.
   *  up-to-date: nothing new. reset: the next launch uses the built-in files. web: not in a native app. */
  status: 'downloaded' | 'pending' | 'up-to-date' | 'reset' | 'web';
  version?: string;
}
export interface Running { bundle: string; version: string; name: string; }
export declare const Slipstream: {
  sync(): Promise<SyncResult>;
  ready(): Promise<{ version: string }>;
  state(): Promise<{ current: Running | null; pending: Running | null; nativeVersion?: string; channel?: string; platform?: 'web' }>;
  reset(): Promise<void>;
};
declare module '@capacitor/cli' {
  export interface PluginsConfig {
    Slipstream?: {
      /** Your update server, e.g. https://updates.example.com */
      server: string;
      /** The app's id from the dashboard. */
      app: string;
      /** production (the default), staging or beta. */
      channel?: 'production' | 'staging' | 'beta';
      /** The public key from "slipstream keys". */
      publicKey: string;
      /** How long a new version has to call ready() before it's rolled back, in milliseconds. Default 10000. */
      readyTimeout?: number;
    };
  }
}
