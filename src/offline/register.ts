/**
 * register.ts: the booth as an installable app that works offline.
 *
 * In a production build it registers the service worker (src/offline/sw.js, which the build
 * completes), asks the browser to keep the booth's storage once the booth is installed, and opens
 * the files the operating system hands an installed booth (double-click a .stl, .3mf or G-code,
 * per public/manifest.webmanifest).
 */

/** The File Handling API's queue (Chromium); not in TypeScript's DOM types yet. */
interface LaunchParams { readonly files?: readonly FileSystemFileHandle[] }
interface LaunchQueue { setConsumer(consumer: (params: LaunchParams) => void): void }

export interface OfflineDeps {
  readonly production: boolean;
  readonly navigator: Navigator;
  readonly window: Window & { readonly launchQueue?: LaunchQueue };
  /** Opens a part the operating system handed over. */
  readonly open: (file: File) => void;
}

export function startOffline({ production, navigator, window, open }: OfflineDeps): void {
  if (production && "serviceWorker" in navigator) {
    // A failed registration leaves the booth as it was: online only.
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    // Installed, the booth is an app whose files the browser should not evict under storage pressure.
    // Only then: Firefox asks the user, which a passing visit should not cause.
    if (window.matchMedia("(display-mode: standalone)").matches) void navigator.storage?.persist?.().catch(() => false);
  }
  window.launchQueue?.setConsumer((params) => {
    const handle = params.files?.[0];
    if (handle !== undefined) void handle.getFile().then(open, () => {});
  });
}
