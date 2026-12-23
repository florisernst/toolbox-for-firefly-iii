import { reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BulkUpdateResult } from '@shared/types/app';
import { useStreamProcessor, type ProgressData } from './useStreamProcessor';

/**
 * Composable for applying many changes at once. The server reports its progress, so there is
 * no limit on how long this may take.
 */
export function useBulkApply() {
  const { t } = useI18n();
  const { processStream } = useStreamProcessor();
  const applying = ref(false);
  const progress = reactive({ current: 0, total: 0 });

  async function apply(url: string, body: Record<string, unknown>): Promise<BulkUpdateResult> {
    applying.value = true;
    Object.assign(progress, { current: 0, total: 0 });

    let result: BulkUpdateResult | undefined;
    let error: string | undefined;
    try {
      await processStream(url, body, ({ type, data }) => {
        if (type === 'progress') Object.assign(progress, data as ProgressData);
        if (type === 'complete') result = data as BulkUpdateResult;
        if (type === 'error') error = (data as { error: string }).error;
      });
    } catch (cause) {
      // Without any progress the request itself failed, otherwise the connection was lost
      if (progress.total === 0) throw cause;
    } finally {
      applying.value = false;
    }

    if (error) throw new Error(error);
    if (!result) throw new Error(t('common.errors.connectionLost', { ...progress }));
    return result;
  }

  return { applying, progress, apply };
}
