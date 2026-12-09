import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { clearSafeStorageFallback } from '../src/utils/safeStorage.js';

afterEach(() => {
  cleanup();
  clearSafeStorageFallback();
});
