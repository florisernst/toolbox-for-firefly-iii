import { onMounted, onUnmounted } from 'vue';

export const USER_SCRIPT_CONFIG_PATH = '/user-script-csv-config.json';

/**
 * Receive CSV files from the user scripts for bank websites. They run on this page too, wait until
 * it is ready, and then pass the file on within the browser.
 *
 * @param onImport Called with the file and the importer configuration that belongs to it
 */
export function useUserScriptImport(onImport: (file: File, config: string) => Promise<void>): void {
  async function onMessage({ origin, data }: MessageEvent): Promise<void> {
    if (origin !== window.location.origin || data?.type !== 'csv-import') return;
    if (typeof data.csv !== 'string' || typeof data.name !== 'string') return;
    const response = await fetch(USER_SCRIPT_CONFIG_PATH);
    if (!response.ok) return;
    await onImport(new File([data.csv], data.name, { type: 'text/csv' }), await response.text());
  }

  onMounted(() => {
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'csv-importer-ready' }, window.location.origin);
  });
  onUnmounted(() => window.removeEventListener('message', onMessage));
}
