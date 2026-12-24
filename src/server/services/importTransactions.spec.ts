import { describe, expect, it, vi } from 'vitest';
import { importTransactions, type ImportTransaction } from './importTransactions.js';
import type { FireflyTransaction } from '../../shared/types/firefly.js';

const tx = (external_id: string | undefined, amount = '10.00'): ImportTransaction => ({
  type: 'withdrawal',
  date: '2030-01-05',
  amount,
  description: 'Test',
  external_id,
});

function createApi(existing: Array<{ external_id: string | null; amount: string }> = []) {
  return {
    getAllTransactions: vi.fn(async () => [
      { id: '1', attributes: { transactions: existing } } as unknown as FireflyTransaction,
    ]),
    createTransaction: vi.fn(async () => ({ id: '2' }) as FireflyTransaction),
    addTagsToTransaction: vi.fn(async () => ({ id: '2' }) as FireflyTransaction),
  };
}

describe('importTransactions', () => {
  it('skips what is in Firefly III already, by external ID and amount', async () => {
    const api = createApi([
      { external_id: 'a', amount: '10.000000000000' },
      { external_id: 'b', amount: '99.00' },
    ]);
    const progress = vi.fn();
    const result = await importTransactions(api, [tx('a'), tx('b'), tx('c')], {}, progress);
    expect(result).toEqual({ successful: [2, 3], skipped: [1], failed: [] });
    expect(api.getAllTransactions).toHaveBeenCalledWith('2029-12-29', '2030-01-12');
    expect(progress.mock.calls).toEqual([[1], [2], [3]]);
  });

  it('does not look for duplicates if not wanted or without IDs', async () => {
    const api = createApi([{ external_id: 'a', amount: '10' }]);
    await importTransactions(api, [tx('a')], { errorIfDuplicate: false });
    await importTransactions(api, [tx(undefined)]);
    expect(api.getAllTransactions).not.toHaveBeenCalled();
    expect(api.createTransaction).toHaveBeenCalledTimes(2);
  });

  it('continues after an error and adds the tags afterwards', async () => {
    const api = createApi();
    api.createTransaction.mockRejectedValueOnce(new Error('broken'));
    const result = await importTransactions(api, [tx('a'), tx('b')], { tags: 'x, y' });
    expect(result).toEqual({ successful: [2], skipped: [], failed: [{ row: 1, error: 'broken' }] });
    expect(api.addTagsToTransaction).toHaveBeenCalledExactlyOnceWith('2', ['x', 'y']);
  });

  it('imports nothing if the existing transactions cannot be read', async () => {
    const api = createApi();
    api.getAllTransactions.mockRejectedValueOnce(new Error('offline'));
    await expect(importTransactions(api, [tx('a')])).rejects.toThrow('offline');
    expect(api.createTransaction).not.toHaveBeenCalled();
  });
});
