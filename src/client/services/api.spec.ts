import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../stores/app';
import api, { DEFAULT_REQUEST_TIMEOUT_SECONDS, setRequestTimeout } from './api';

describe('request timeout', () => {
  afterEach(() => setRequestTimeout(DEFAULT_REQUEST_TIMEOUT_SECONDS));

  it('uses the value of the settings and keeps it in range', () => {
    setActivePinia(createPinia());
    const store = useAppStore();
    expect(api.defaults.timeout).toBe(DEFAULT_REQUEST_TIMEOUT_SECONDS * 1000);

    store.requestTimeoutSeconds = 120;
    expect(api.defaults.timeout).toBe(120_000);

    store.requestTimeoutSeconds = 0;
    expect(store.requestTimeoutSeconds).toBe(10);
    expect(api.defaults.timeout).toBe(10_000);

    store.requestTimeoutSeconds = NaN;
    expect(store.requestTimeoutSeconds).toBe(DEFAULT_REQUEST_TIMEOUT_SECONDS);
  });

  it('explains that the server may still be working', async () => {
    setRequestTimeout(20);
    const request = api.get('/slow', {
      adapter: (config: InternalAxiosRequestConfig) =>
        Promise.reject(new AxiosError('timeout exceeded', AxiosError.ECONNABORTED, config)),
    });
    await expect(request).rejects.toThrow(/20 seconds.*still be working/);
  });
});
