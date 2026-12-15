// @vitest-environment jsdom
import './setup.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { CampaignsView } from '../src/components/admin/CampaignsView.js';
import {
  compressImageFile,
  DeviceFileReadError,
  readSelectedFileIntoMemory,
} from '../src/utils/imageCompressor.js';
import { api, clearClientCache } from '../src/api/client.js';

function makeJpegBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 16));
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  return bytes;
}

function makePngBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 16));
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  bytes[4] = 0x0d;
  bytes[5] = 0x0a;
  bytes[6] = 0x1a;
  bytes[7] = 0x0a;
  return bytes;
}

function makeWebpBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 16));
  bytes[0] = 0x52; // R
  bytes[1] = 0x49; // I
  bytes[2] = 0x46; // F
  bytes[3] = 0x46; // F
  bytes[8] = 0x57; // W
  bytes[9] = 0x45; // E
  bytes[10] = 0x42; // B
  bytes[11] = 0x50; // P
  return bytes;
}

describe('Campaign Image Upload & Telegram WebView Buffering', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearClientCache();
    sessionStorage.clear();
    localStorage.clear();

    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => 'blob:mock-preview');
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-preview');
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Normal website upload & FormData: buffers JPEG/PNG/WebP immediately, preserves filename/MIME, and omits manual Content-Type on FormData', async () => {
    const fetchSpy = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries/presign-upload')) {
        // Force fallback to Tier 2 FormData backend relay so we verify FormData & headers directly
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response);
      }
      if (urlStr.includes('/admin/lotteries/upload-image')) {
        // Must NOT set manual Content-Type: multipart/form-data header
        const hdrs = (options?.headers || {}) as Record<string, string>;
        expect(hdrs['Content-Type']).toBeUndefined();
        expect(hdrs['content-type']).toBeUndefined();
        expect(options?.body).toBeInstanceOf(FormData);
        const fd = options?.body as FormData;
        const uploaded = fd.get('file') as File;
        expect(uploaded).toBeTruthy();
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            url: `https://cdn.example.com/${uploaded.name}`,
          }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });
    global.fetch = fetchSpy;

    for (const sample of [
      { bytes: makeJpegBytes(), name: 'prize.jpg', type: 'image/jpeg' },
      { bytes: makePngBytes(), name: 'prize.png', type: 'image/png' },
      { bytes: makeWebpBytes(), name: 'prize.webp', type: 'image/webp' },
    ]) {
      const file = new File([sample.bytes], sample.name, { type: sample.type });
      const buffered = await readSelectedFileIntoMemory(file);
      expect(buffered.mimeType).toBe(sample.type);
      expect(buffered.filename).toBe(sample.name);
      expect(buffered.bytes.byteLength).toBe(sample.bytes.byteLength);

      const res = await api.uploadCampaignImage(buffered.blob, buffered.filename);
      expect(res.success).toBe(true);
      expect(res.url).toBe(`https://cdn.example.com/${sample.name}`);
    }

    const uploadCalls = fetchSpy.mock.calls.filter(([u]) =>
      String(u).includes('/admin/lotteries/upload-image'),
    );
    expect(uploadCalls.length).toBe(3);
  });

  it('2. Android Telegram Gallery NotReadableError after async yield: immediate buffering captures bytes BEFORE network calls', async () => {
    const galleryBytes = makeJpegBytes(128);
    const galleryFile = new File([galleryBytes], 'IMG_20261202.jpg', { type: 'image/jpeg' });
    let readCount = 0;

    // Simulate Telegram Android content:// URI: only readable once immediately at selection;
    // any delayed or repeated read throws NotReadableError.
    Object.defineProperty(galleryFile, 'arrayBuffer', {
      value: vi.fn().mockImplementation(async () => {
        readCount++;
        if (readCount > 1) {
          throw new DOMException('The requested file could not be read', 'NotReadableError');
        }
        return galleryBytes.buffer.slice(0);
      }),
    });

    let capturedPutBody: Blob | null = null;
    global.fetch = vi.fn().mockImplementation(async (url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries') && !urlStr.includes('upload') && !urlStr.includes('presign')) {
        return { ok: true, status: 200, json: async () => [] } as Response;
      }
      if (urlStr.includes('/admin/lotteries/presign-upload')) {
        // Simulate 40ms network delay before PUT happens
        await new Promise((r) => setTimeout(r, 40));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            uploadUrl: 'https://storage.supabase.co/signed/prize.jpg',
            publicUrl: 'https://storage.supabase.co/public/prize.jpg',
            storedFileName: 'prize.jpg',
            bucket: 'campaign-images',
          }),
        } as Response;
      }
      if (urlStr.includes('storage.supabase.co/signed')) {
        capturedPutBody = options?.body as Blob;
        return { ok: true, status: 200, text: async () => '' } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Create a Online House/i }));
    expect(screen.getByText('Create New Online House Campaign')).toBeInTheDocument();
    expect(screen.queryByText(/Create New Lottery Campaign/i)).not.toBeInTheDocument();
    const fileInput = document.querySelector('[data-testid="campaign-image-upload-input"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    // Must include a non-media MIME alongside image/* to bypass Android Telegram Photo Picker bugs
    expect(fileInput.accept).toBe('image/*,application/pdf');

    fireEvent.change(fileInput, { target: { files: [galleryFile] } });

    await waitFor(() => {
      const urlInput = screen.getByPlaceholderText(/Or paste image URL/i) as HTMLInputElement;
      expect(urlInput.value).toBe('https://storage.supabase.co/public/prize.jpg');
    });

    // The original File was read only ONCE immediately on selection, never repeatedly
    expect(readCount).toBe(1);
    expect(capturedPutBody).toBeTruthy();
    expect(capturedPutBody!.size).toBe(128);
  });

  it('3. Android Telegram From Files picker with empty MIME type infers MIME from extension and uploads via FormData', async () => {
    const pngBytes = makePngBytes(96);
    const filesPickerItem = new File([pngBytes], 'poster_from_downloads.png', { type: '' });

    global.fetch = vi.fn().mockImplementation(async (url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries') && !urlStr.includes('upload') && !urlStr.includes('presign')) {
        return { ok: true, status: 200, json: async () => [] } as Response;
      }
      if (urlStr.includes('/admin/lotteries/presign-upload')) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      if (urlStr.includes('/admin/lotteries/upload-image')) {
        const fd = options?.body as FormData;
        const sent = fd.get('file') as File;
        expect(sent.name).toBe('poster_from_downloads.png');
        expect(sent.type).toBe('image/png');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            url: 'https://cdn.example.com/poster_from_downloads.png',
          }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Create a Online House/i }));

    const fromFilesInput = document.querySelector('input[type="file"][accept="*/*"]') as HTMLInputElement;
    expect(fromFilesInput).toBeTruthy();

    fireEvent.change(fromFilesInput, { target: { files: [filesPickerItem] } });

    await waitFor(() => {
      const urlInput = screen.getByPlaceholderText(/Or paste image URL/i) as HTMLInputElement;
      expect(urlInput.value).toBe('https://cdn.example.com/poster_from_downloads.png');
    });
  });

  it('4. Large images trigger compression pipeline and return compressed Blob while falling back cleanly when Canvas APIs are absent', async () => {
    const largeBytes = makeJpegBytes(300 * 1024);
    const largeBlob = new Blob([largeBytes], { type: 'image/jpeg' });
    const compressedBytes = makeJpegBytes(40 * 1024);

    // Mock createImageBitmap + Canvas 2D compression in jsdom
    const closeMock = vi.fn();
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = vi
      .fn()
      .mockResolvedValue({ width: 2400, height: 1800, close: closeMock });

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            fillStyle: '',
            fillRect: vi.fn(),
            drawImage: vi.fn(),
          }),
          toBlob: (cb: (b: Blob | null) => void, mime: string) => {
            cb(new Blob([compressedBytes], { type: mime }));
          },
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });

    const compressed = await compressImageFile(largeBlob, { maxDimension: 1200, quality: 0.85 });
    expect(compressed.size).toBe(40 * 1024);
    expect(compressed.type).toBe('image/jpeg');
    expect(closeMock).toHaveBeenCalled();

    // Without createImageBitmap/Canvas errors, gracefully falls back to buffered Blob
    delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    const fallbackRes = await compressImageFile(largeBlob);
    expect(fallbackRes.size).toBe(300 * 1024);
  });

  it('5. Rejects invalid file types, surfaces NotReadableError on truly unreadable/empty files, and handles cancellation + retry', async () => {
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.toString().includes('/admin/lotteries') && !url.toString().includes('upload')) {
        return { ok: true, status: 200, json: async () => [] } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ url: 'https://cdn.example.com/ok.jpg' }) } as Response;
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Create a Online House/i }));

    const fileInput = document.querySelector('[data-testid="campaign-image-upload-input"]') as HTMLInputElement;

    // A. Cancellation (no file selected) -> no error, no upload
    fireEvent.change(fileInput, { target: { files: [] } });
    expect(screen.queryByText(/Selected file must be an image/i)).not.toBeInTheDocument();

    // B. Invalid file type
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    await waitFor(() => {
      expect(screen.getByText(/Selected file must be an image/i)).toBeInTheDocument();
    });

    // C. Truly unreadable file (all readers fail with NotReadableError) -> never suppressed or faked as success
    const unreadableFile = new File([], 'corrupt.jpg', { type: 'image/jpeg' });
    Object.defineProperty(unreadableFile, 'arrayBuffer', {
      value: vi.fn().mockRejectedValue(new DOMException('File not readable', 'NotReadableError')),
    });
    const origFileReader = globalThis.FileReader;
    class FailingFileReader {
      public error = new DOMException('File not readable', 'NotReadableError');
      public onerror: (() => void) | null = null;
      readAsArrayBuffer() {
        setTimeout(() => this.onerror?.(), 0);
      }
      readAsDataURL() {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = FailingFileReader;
    const origResponse = globalThis.Response;
    (globalThis as unknown as { Response: unknown }).Response = class {
      arrayBuffer() {
        return Promise.reject(new DOMException('File not readable', 'NotReadableError'));
      }
    };

    try {
      await expect(readSelectedFileIntoMemory(unreadableFile)).rejects.toThrow(DeviceFileReadError);
    } finally {
      (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
      (globalThis as unknown as { Response: unknown }).Response = origResponse;
    }

    // D. Retry with a valid JPEG file succeeds cleanly after earlier error
    const validFile = new File([makeJpegBytes()], 'retry.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    await waitFor(() => {
      const urlInput = screen.getByPlaceholderText(/Or paste image URL/i) as HTMLInputElement;
      expect(urlInput.value).toBe('https://cdn.example.com/ok.jpg');
    });
  });

  it('6. Rescues Android Photo Picker NotReadableError via createImageBitmap + Canvas fallback', async () => {
    const pickerFile = new File([], 'android_picker.jpg', { type: 'image/jpeg' });
    Object.defineProperty(pickerFile, 'arrayBuffer', {
      value: vi.fn().mockRejectedValue(new DOMException('File not readable', 'NotReadableError')),
    });

    const origFileReader = globalThis.FileReader;
    const origResponse = globalThis.Response;
    const origBitmap = (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
    const origCreateElement = document.createElement.bind(document);

    class FailingFileReader {
      public error = new DOMException('File not readable', 'NotReadableError');
      public onerror: (() => void) | null = null;
      readAsArrayBuffer() {
        setTimeout(() => this.onerror?.(), 0);
      }
      readAsDataURL() {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = FailingFileReader;
    (globalThis as unknown as { Response: unknown }).Response = class {
      arrayBuffer() {
        return Promise.reject(new DOMException('File not readable', 'NotReadableError'));
      }
    };

    const closeMock = vi.fn();
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = vi
      .fn()
      .mockResolvedValue({ width: 800, height: 600, close: closeMock });

    const rescuedBytes = makeJpegBytes(2048);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '',
            fillRect: vi.fn(),
            drawImage: vi.fn(),
          }),
          toBlob: (cb: (b: Blob | null) => void, mime: string) => {
            const outBlob = new Blob([rescuedBytes], { type: mime });
            Object.defineProperty(outBlob, 'arrayBuffer', {
              value: async () => rescuedBytes.buffer.slice(0),
            });
            cb(outBlob);
          },
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });

    try {
      const buffered = await readSelectedFileIntoMemory(pickerFile);
      expect(buffered.stageUsed).toBe('ImageBitmapCanvasDecode');
      expect(buffered.bytes.byteLength).toBe(2048);
      expect(buffered.mimeType).toBe('image/jpeg');
      expect(closeMock).toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
      (globalThis as unknown as { Response: unknown }).Response = origResponse;
      if (origBitmap === undefined) {
        delete (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap = origBitmap;
      }
    }
  });

  it('7. Attempts native FormData upload fallback when file.size > 0 and JS readers throw NotReadableError', async () => {
    const nativeOnlyBytes = makeJpegBytes(256);
    const restrictedFile = new File([nativeOnlyBytes], 'telegram_gallery.jpg', { type: 'image/jpeg' });
    Object.defineProperty(restrictedFile, 'arrayBuffer', {
      value: vi.fn().mockRejectedValue(new DOMException('File not readable', 'NotReadableError')),
    });
    Object.defineProperty(restrictedFile, 'slice', {
      value: vi.fn().mockImplementation(() => {
        throw new DOMException('File not readable', 'NotReadableError');
      }),
    });

    const origFileReader = globalThis.FileReader;
    const origResponse = globalThis.Response;
    class FailingFileReader {
      public error = new DOMException('File not readable', 'NotReadableError');
      public onerror: (() => void) | null = null;
      readAsArrayBuffer() {
        setTimeout(() => this.onerror?.(), 0);
      }
      readAsDataURL() {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = FailingFileReader;
    (globalThis as unknown as { Response: unknown }).Response = class {
      arrayBuffer() {
        return Promise.reject(new DOMException('File not readable', 'NotReadableError'));
      }
    };

    let formUploadCalled = false;
    global.fetch = vi.fn().mockImplementation(async (url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries') && !urlStr.includes('upload')) {
        return { ok: true, status: 200, json: async () => [] } as Response;
      }
      if (urlStr.includes('/admin/lotteries/upload-image')) {
        formUploadCalled = true;
        expect(options?.body).toBeInstanceOf(FormData);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            url: 'https://cdn.example.com/native_stream_rescued.jpg',
          }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    try {
      render(<CampaignsView onInspectInventory={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Create a Online House/i }));
      const fileInput = document.querySelector('[data-testid="campaign-image-upload-input"]') as HTMLInputElement;
      fireEvent.change(fileInput, { target: { files: [restrictedFile] } });

      await waitFor(() => {
        const urlInput = screen.getByPlaceholderText(/Or paste image URL/i) as HTMLInputElement;
        expect(urlInput.value).toBe('https://cdn.example.com/native_stream_rescued.jpg');
      });
      expect(formUploadCalled).toBe(true);
    } finally {
      (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
      (globalThis as unknown as { Response: unknown }).Response = origResponse;
    }
  });
});
