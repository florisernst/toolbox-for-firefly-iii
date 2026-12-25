import { onMounted, onUnmounted } from 'vue';

/**
 * Receive CSV files from user scripts for bank websites. They run on this page too, wait until it is
 * ready, and then pass the file on within the browser.
 */
export function useUserScriptImport(onImport: (file: File) => Promise<void>): void {
  async function onMessage({ origin, data }: MessageEvent): Promise<void> {
    if (origin !== window.location.origin || data?.type !== 'csv-import') return;
    if (typeof data.csv !== 'string' || typeof data.name !== 'string') return;
    await onImport(new File([data.csv], data.name, { type: 'text/csv' }));
  }

  onMounted(() => {
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'csv-importer-ready' }, window.location.origin);
  });
  onUnmounted(() => window.removeEventListener('message', onMessage));
}
