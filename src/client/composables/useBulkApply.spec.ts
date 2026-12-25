import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBulkApply } from './useBulkApply';

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const RESULT = { successful: ['1'], failed: [{ transactionId: '2', error: 'Not found' }] };
const event = (type: string, data: unknown) => `data: ${JSON.stringify({ type, data })}\n\n`;

function mockAnswer(...events: string[]) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(events.join(''))));
}

describe('useBulkApply', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tracks the progress and returns the result', async () => {
    mockAnswer(
      event('progress', { current: 0, total: 2 }),
      event('progress', { current: 2, total: 2 }),
      event('complete', RESULT)
    );
    const { applying, progress, apply } = useBulkApply();

    const pending = apply('/api/amazon/apply', { matches: [] });
    expect(applying.value).toBe(true);

    expect(await pending).toEqual(RESULT);
    expect(applying.value).toBe(false);
    expect(progress).toEqual({ current: 2, total: 2 });
  });

  it('reports errors of the server', async () => {
    mockAnswer(event('progress', { current: 0, total: 2 }), event('error', { error: 'Broken' }));
    await expect(useBulkApply().apply('/api/amazon/apply', {})).rejects.toThrow('Broken');
  });

  it('reports a lost connection', async () => {
    mockAnswer(event('progress', { current: 1, total: 2 }));
    const { applying, apply } = useBulkApply();
    await expect(apply('/api/amazon/apply', {})).rejects.toThrow('common.errors.connectionLost');
    expect(applying.value).toBe(false);
  });
});
