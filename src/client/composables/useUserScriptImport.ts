import { onMounted, onUnmounted } from 'vue';

/** Pages that take files. The message with the file has its content in the field "csv" or "purchases". */
const TARGETS = {
  csv: { ready: 'csv-importer-ready', type: 'csv-import', mimeType: 'text/csv' },
  purchases: {
    ready: 'purchase-extender-ready',
    type: 'purchases-import',
    mimeType: 'application/json',
  },
};

/**
 * Receive files from user scripts for the websites of banks and shops. They run on this page too,
 * wait until it is ready, and then pass the file on within the browser.
 */
export function useUserScriptImport(
  field: keyof typeof TARGETS,
  onImport: (file: File) => Promise<void>
): void {
  const { ready, type, mimeType } = TARGETS[field];

  async function onMessage({ origin, data }: MessageEvent): Promise<void> {
    if (origin !== window.location.origin || data?.type !== type) return;
    if (typeof data[field] !== 'string' || typeof data.name !== 'string') return;
    await onImport(new File([data[field]], data.name, { type: mimeType }));
  }

  onMounted(() => {
    window.addEventListener('message', onMessage);
    window.postMessage({ type: ready }, window.location.origin);
  });
  onUnmounted(() => window.removeEventListener('message', onMessage));
}
