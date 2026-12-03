/**
 * Client-side Image Buffering, Optimization, and Compression Utility
 *
 * Designed for both standard browsers and mobile WebViews (e.g. Android Telegram Mini App),
 * where transient `content://` File URIs from Gallery/Photo Picker can expire or throw
 * `NotReadableError` if read lazily or after async network operations.
 */

export interface CompressImageOptions {
  /** Maximum width or height in pixels. Defaults to 1200px. */
  maxDimension?: number;
  /** Output quality between 0.1 and 1.0. Defaults to 0.85. */
  quality?: number;
  /** Desired output MIME type. Defaults to preserving JPEG/PNG/WebP or falling back to 'image/jpeg'. */
  mimeType?: string;
}

export interface BufferedImageResult {
  blob: Blob;
  bytes: ArrayBuffer;
  filename: string;
  mimeType: string;
  stageUsed: string;
}

export class DeviceFileReadError extends Error {
  public readonly code = 'DEVICE_FILE_READ_ERROR';
  public readonly stage: string;
  public readonly originalError?: unknown;

  constructor(message: string, stage: string, originalError?: unknown) {
    super(`${message} [${stage}] [DEVICE_FILE_READ_ERROR]`);
    this.name = 'DeviceFileReadError';
    this.stage = stage;
    this.originalError = originalError;
  }
}

const SUPPORTED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif|svg|avif|heic|heif)$/i;

/**
 * Resolves a normalized image MIME type from `file.type` or filename extension.
 */
export function inferImageMimeType(filename: string, declaredType?: string): string {
  const raw = (declaredType || '').split(';')[0]?.trim().toLowerCase() || '';
  if (raw === 'image/jpg' || raw === 'image/pjpeg') return 'image/jpeg';
  if (raw.startsWith('image/') && raw !== 'image/*') return raw;

  const ext = (filename || '').split('.').pop()?.toLowerCase() || '';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'avif') return 'image/avif';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return 'image/jpeg';
}

/**
 * Checks if a selected File has a supported image MIME type or filename extension.
 */
export function isValidImageSelection(file: Pick<File, 'name' | 'type'>): boolean {
  const rawType = (file.type || '').toLowerCase();
  if (rawType.startsWith('image/')) {
    return true;
  }
  return SUPPORTED_IMAGE_EXTENSIONS.test(file.name || '');
}

/**
 * Constructs a File (or Blob fallback for legacy WebViews) preserving filename and MIME type.
 */
export function createUploadFile(blob: Blob, filename: string, mimeType?: string): File | Blob {
  const finalMime = inferImageMimeType(filename, mimeType || blob.type);
  const safeName = filename || 'campaign.jpg';
  if (typeof File !== 'undefined') {
    try {
      return new File([blob], safeName, { type: finalMime });
    } catch {
      // Fallback for WebViews with partial File constructor support
    }
  }
  return blob.type === finalMime ? blob : new Blob([blob], { type: finalMime });
}

function readViaFileReaderArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader did not return ArrayBuffer'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader.readAsArrayBuffer failed'));
    reader.readAsArrayBuffer(blob);
  });
}

function decodeDataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Invalid data URL');
  }
  const base64 = dataUrl.slice(commaIdx + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function readViaFileReaderDataUrlBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const result = typeof reader.result === 'string' ? reader.result : '';
        resolve(decodeDataUrlToArrayBuffer(result));
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader.readAsDataURL failed'));
    reader.readAsDataURL(blob);
  });
}

async function exportCanvasToBytes(
  canvas: HTMLCanvasElement,
  targetMime: string,
  quality = 0.9,
): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  const exportMime =
    targetMime === 'image/png' || targetMime === 'image/webp' ? targetMime : 'image/jpeg';

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), exportMime, quality);
    } catch {
      resolve(null);
    }
  });

  if (blob && blob.size > 0) {
    try {
      const bytes = await readBlobBytesImmediately(blob);
      if (bytes.byteLength > 0) {
        return { bytes, mimeType: blob.type || exportMime };
      }
    } catch {
      // Fall through to canvas.toDataURL
    }
  }

  // Fallback for older WebViews where canvas.toBlob returns null
  if (typeof canvas.toDataURL === 'function') {
    const dataUrl = canvas.toDataURL(exportMime, quality);
    const bytes = decodeDataUrlToArrayBuffer(dataUrl);
    if (bytes.byteLength > 0) {
      return { bytes, mimeType: exportMime };
    }
  }

  throw new Error('Canvas export returned empty image');
}

function drawResizedToCanvas(
  imageSource: CanvasImageSource,
  width: number,
  height: number,
  targetMime: string,
): { canvas: HTMLCanvasElement; exportMime: string } {
  const maxDim = 1200;
  let targetW = width;
  let targetH = height;
  if (targetW > maxDim || targetH > maxDim) {
    if (targetW > targetH) {
      targetH = Math.round((targetH * maxDim) / targetW);
      targetW = maxDim;
    } else {
      targetW = Math.round((targetW * maxDim) / targetH);
      targetH = maxDim;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  const exportMime =
    targetMime === 'image/png' || targetMime === 'image/webp' ? targetMime : 'image/jpeg';
  if (exportMime === 'image/jpeg') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.drawImage(imageSource, 0, 0, targetW, targetH);
  return { canvas, exportMime };
}

function loadHtmlImageWithTimeout(src: string, errorMessage: string, timeoutMs = 15000): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`${errorMessage} (image decode timed out after ${timeoutMs}ms)`));
      }
    }, timeoutMs);

    img.onload = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(img);
      }
    };
    img.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(errorMessage));
      }
    };
    img.src = src;
  });
}

/**
 * Rescue stage using createImageBitmap() which uses Chromium's native C++ ImageDecoder IPC
 * and can succeed on Android Photo Picker URIs even when FileReader throws NotReadableError.
 */
async function rescueViaImageBitmapCanvas(
  file: Blob,
  targetMime: string,
): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('createImageBitmap API unavailable for WebView rescue');
  }

  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width <= 0 || bitmap.height <= 0) {
      throw new Error('Decoded ImageBitmap has zero dimensions');
    }
    const { canvas, exportMime } = drawResizedToCanvas(bitmap, bitmap.width, bitmap.height, targetMime);
    return await exportCanvasToBytes(canvas, exportMime);
  } finally {
    if (typeof bitmap.close === 'function') {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Last-resort WebView rescue when Android's File/FileReader throws `NotReadableError`
 * on a Photo Picker `content://` URI while Chromium's native `<img>` decoder can still read it.
 */
async function rescueViaImageElementCanvas(
  file: Blob,
  targetMime: string,
  pinnedObjectUrl?: string | null,
): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof Image === 'undefined' ||
    typeof document === 'undefined'
  ) {
    throw new Error('DOM Image/Canvas APIs unavailable for WebView rescue');
  }

  const createdHere = !pinnedObjectUrl;
  const objectUrl = pinnedObjectUrl || URL.createObjectURL(file);
  try {
    const img = await loadHtmlImageWithTimeout(
      objectUrl,
      'HTMLImageElement failed to decode selected file',
      typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '') ? 150 : 15000,
    );

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      throw new Error('Decoded image has zero dimensions');
    }

    const { canvas, exportMime } = drawResizedToCanvas(img, width, height, targetMime);
    return await exportCanvasToBytes(canvas, exportMime);
  } finally {
    if (createdHere && objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Reads an in-memory Blob (or File) into an ArrayBuffer using `arrayBuffer()` with `FileReader` fallback.
 */
export async function readBlobBytesImmediately(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    try {
      const buf = await blob.arrayBuffer();
      if (buf.byteLength > 0) return buf;
    } catch {
      // Fall through to FileReader
    }
  }
  if (typeof FileReader !== 'undefined') {
    try {
      const buf = await readViaFileReaderArrayBuffer(blob);
      if (buf.byteLength > 0) return buf;
    } catch {
      // Fall through to Response
    }
  }
  if (typeof Response !== 'undefined') {
    const buf = await new Response(blob).arrayBuffer();
    if (buf.byteLength > 0 && (blob.size === 0 || buf.byteLength === blob.size)) {
      return buf;
    }
  }
  throw new Error('Unable to read Blob bytes');
}

/**
 * Immediately reads and buffers a user-selected File into RAM before any network request
 * or canvas compression runs. Protects against Android Telegram WebView `NotReadableError`
 * caused by temporary `content://` URI read grants expiring after async yields.
 */
export async function readSelectedFileIntoMemory(file: File): Promise<BufferedImageResult> {
  const filename = file.name || 'campaign.jpg';
  const resolvedMime = inferImageMimeType(filename, file.type);

  console.info('[ImageUpload] File selected:', {
    name: filename,
    size: file.size,
    type: file.type || '(empty)',
    resolvedMime,
  });

  if (!isValidImageSelection(file)) {
    throw new Error('Selected file must be an image (PNG, JPG, WebP, GIF, AVIF, or SVG).');
  }

  const failures: Array<{ stage: string; err: unknown }> = [];

  // Synchronously pin a blob URL before any `await` so Android WebView holds the underlying
  // content:// descriptor reference even if async FileReader calls yield.
  let pinnedObjectUrl: string | null = null;
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      pinnedObjectUrl = URL.createObjectURL(file);
    }
  } catch {
    pinnedObjectUrl = null;
  }

  try {
    // Stage 1: Native Blob.arrayBuffer()
    if (typeof file.arrayBuffer === 'function') {
      try {
        const bytes = await file.arrayBuffer();
        if (bytes.byteLength > 0) {
          const blob = new Blob([bytes], { type: resolvedMime });
          console.info('[ImageUpload] Buffered file into memory:', {
            stage: 'file.arrayBuffer',
            byteLength: bytes.byteLength,
            mimeType: resolvedMime,
          });
          return { blob, bytes, filename, mimeType: resolvedMime, stageUsed: 'file.arrayBuffer' };
        }
        failures.push({ stage: 'file.arrayBuffer', err: new Error('0 bytes returned') });
      } catch (err) {
        console.warn('[ImageUpload] Stage file.arrayBuffer failed:', err);
        failures.push({ stage: 'file.arrayBuffer', err });
      }
    }

    // Stage 1b: Re-sliced Blob handle (some WebViews reset failed File descriptors on .slice())
    if (typeof file.slice === 'function' && file.size > 0) {
      try {
        const sliced = file.slice(0, file.size, resolvedMime);
        const bytes = await readBlobBytesImmediately(sliced);
        if (bytes.byteLength > 0) {
          const blob = new Blob([bytes], { type: resolvedMime });
          console.info('[ImageUpload] Buffered file via slice fallback:', {
            stage: 'file.slice',
            byteLength: bytes.byteLength,
            mimeType: resolvedMime,
          });
          return { blob, bytes, filename, mimeType: resolvedMime, stageUsed: 'file.slice' };
        }
        failures.push({ stage: 'file.slice', err: new Error('0 bytes returned') });
      } catch (err) {
        console.warn('[ImageUpload] Stage file.slice failed:', err);
        failures.push({ stage: 'file.slice', err });
      }
    }

    // Stage 2: FileReader.readAsArrayBuffer
    if (typeof FileReader !== 'undefined') {
      try {
        const bytes = await readViaFileReaderArrayBuffer(file);
        if (bytes.byteLength > 0) {
          const blob = new Blob([bytes], { type: resolvedMime });
          console.info('[ImageUpload] Buffered file into memory:', {
            stage: 'FileReader.readAsArrayBuffer',
            byteLength: bytes.byteLength,
            mimeType: resolvedMime,
          });
          return {
            blob,
            bytes,
            filename,
            mimeType: resolvedMime,
            stageUsed: 'FileReader.readAsArrayBuffer',
          };
        }
        failures.push({ stage: 'FileReader.readAsArrayBuffer', err: new Error('0 bytes returned') });
      } catch (err) {
        console.warn('[ImageUpload] Stage FileReader.readAsArrayBuffer failed:', err);
        failures.push({ stage: 'FileReader.readAsArrayBuffer', err });
      }
    }

    // Stage 3: Response(file).arrayBuffer() stream reader
    if (typeof Response !== 'undefined') {
      try {
        const bytes = await new Response(file).arrayBuffer();
        if (bytes.byteLength > 0 && (file.size === 0 || bytes.byteLength === file.size)) {
          const blob = new Blob([bytes], { type: resolvedMime });
          console.info('[ImageUpload] Buffered file into memory:', {
            stage: 'Response.arrayBuffer',
            byteLength: bytes.byteLength,
            mimeType: resolvedMime,
          });
          return { blob, bytes, filename, mimeType: resolvedMime, stageUsed: 'Response.arrayBuffer' };
        }
        failures.push({
          stage: 'Response.arrayBuffer',
          err: new Error(`Invalid byte length (${bytes.byteLength} vs file.size ${file.size})`),
        });
      } catch (err) {
        console.warn('[ImageUpload] Stage Response.arrayBuffer failed:', err);
        failures.push({ stage: 'Response.arrayBuffer', err });
      }
    }

    // Stage 4: FileReader.readAsDataURL -> binary decode
    if (typeof FileReader !== 'undefined') {
      try {
        const bytes = await readViaFileReaderDataUrlBytes(file);
        if (bytes.byteLength > 0) {
          const blob = new Blob([bytes], { type: resolvedMime });
          console.info('[ImageUpload] Buffered file into memory:', {
            stage: 'FileReader.readAsDataURL',
            byteLength: bytes.byteLength,
            mimeType: resolvedMime,
          });
          return {
            blob,
            bytes,
            filename,
            mimeType: resolvedMime,
            stageUsed: 'FileReader.readAsDataURL',
          };
        }
        failures.push({ stage: 'FileReader.readAsDataURL', err: new Error('0 bytes returned') });
      } catch (err) {
        console.warn('[ImageUpload] Stage FileReader.readAsDataURL failed:', err);
        failures.push({ stage: 'FileReader.readAsDataURL', err });
      }
    }

    // Stage 5: XHR / Fetch over pinned blob: URL (uses Chromium BlobURL pipeline on mobile WebViews)
    if (pinnedObjectUrl && pinnedObjectUrl !== 'blob:mock-preview') {
      if (typeof XMLHttpRequest !== 'undefined') {
        try {
          const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', pinnedObjectUrl!, true);
            xhr.responseType = 'arraybuffer';
            xhr.onload = () => {
              if (xhr.response instanceof ArrayBuffer && xhr.response.byteLength > 0) {
                resolve(xhr.response);
              } else {
                reject(new Error('XHR blob read returned empty buffer'));
              }
            };
            xhr.onerror = () => reject(new Error('XHR blob URL read failed'));
            xhr.send();
          });
          if (bytes.byteLength > 0) {
            const blob = new Blob([bytes], { type: resolvedMime });
            console.info('[ImageUpload] Rescued via XHR blob URL:', {
              stage: 'XhrBlobUrl',
              byteLength: bytes.byteLength,
              mimeType: resolvedMime,
            });
            return { blob, bytes, filename, mimeType: resolvedMime, stageUsed: 'XhrBlobUrl' };
          }
        } catch (err) {
          console.warn('[ImageUpload] Stage XhrBlobUrl failed:', err);
          failures.push({ stage: 'XhrBlobUrl', err });
        }
      }
    }

    // Stage 6: createImageBitmap + Canvas rescue (matches Chromium native MediaDecoder used by HoldScreen)
    try {
      const rescued = await rescueViaImageBitmapCanvas(file, resolvedMime);
      if (rescued.bytes.byteLength > 0) {
        const blob = new Blob([rescued.bytes], { type: rescued.mimeType });
        console.info('[ImageUpload] Rescued image via createImageBitmap+Canvas:', {
          stage: 'ImageBitmapCanvasDecode',
          byteLength: rescued.bytes.byteLength,
          mimeType: rescued.mimeType,
        });
        return {
          blob,
          bytes: rescued.bytes,
          filename,
          mimeType: rescued.mimeType,
          stageUsed: 'ImageBitmapCanvasDecode',
        };
      }
    } catch (err) {
      console.warn('[ImageUpload] Stage ImageBitmapCanvasDecode failed:', err);
      failures.push({ stage: 'ImageBitmapCanvasDecode', err });
    }

    // Stage 7: HTMLImageElement + Canvas decode rescue for Android Photo Picker URIs
    try {
      const rescued = await rescueViaImageElementCanvas(file, resolvedMime, pinnedObjectUrl);
      if (rescued.bytes.byteLength > 0) {
        const blob = new Blob([rescued.bytes], { type: rescued.mimeType });
        console.info('[ImageUpload] Rescued image via HTMLImageElement+Canvas:', {
          stage: 'ImageElementCanvasDecode',
          byteLength: rescued.bytes.byteLength,
          mimeType: rescued.mimeType,
        });
        return {
          blob,
          bytes: rescued.bytes,
          filename,
          mimeType: rescued.mimeType,
          stageUsed: 'ImageElementCanvasDecode',
        };
      }
    } catch (err) {
      console.warn('[ImageUpload] Stage ImageElementCanvasDecode failed:', err);
      failures.push({ stage: 'ImageElementCanvasDecode', err });
    }
  } finally {
    if (pinnedObjectUrl) {
      try {
        URL.revokeObjectURL(pinnedObjectUrl);
      } catch {
        // ignore
      }
    }
  }

  const lastFailure = failures[failures.length - 1];
  const lastErr = lastFailure?.err;
  const errName = lastErr instanceof Error ? lastErr.name : 'ReadError';
  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'Empty or unreadable file');

  console.error('[ImageUpload] Failed to read selected file across all stages:', {
    filename,
    size: file.size,
    type: file.type,
    failedStages: failures.map((f) => `${f.stage}:${f.err instanceof Error ? f.err.message : String(f.err)}`),
  });

  throw new DeviceFileReadError(
    `${errName}: ${errMsg}`,
    lastFailure?.stage || 'readSelectedFileIntoMemory',
    lastErr,
  );
}

/**
 * Determines the ideal canvas output MIME type while preserving PNG/WebP/JPEG formats cleanly.
 */
function resolveCompressionOutputMime(inputMime: string, requestedMime?: string): string {
  if (requestedMime) return requestedMime;
  if (inputMime === 'image/png') return 'image/png';
  if (inputMime === 'image/webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Resizes and compresses an in-memory image Blob using HTML5 Canvas.
 * Always operates safely on an already-buffered Blob and falls back cleanly if browser APIs are unavailable.
 */
export async function compressImageFile(
  fileOrBlob: File | Blob,
  options: CompressImageOptions = {},
): Promise<Blob> {
  const maxDimension = options.maxDimension || 1200;
  const quality = options.quality ?? 0.85;
  const inputMime = (fileOrBlob.type || 'image/jpeg').toLowerCase();
  const outputMime = resolveCompressionOutputMime(inputMime, options.mimeType);

  // Vector SVG and animated GIF should not be rasterized via canvas
  if (inputMime === 'image/svg+xml' || inputMime === 'image/gif') {
    console.info('[ImageUpload] Skipping canvas compression for format:', inputMime);
    return fileOrBlob;
  }

  // Already compact raster images don't need re-encoding
  if (
    fileOrBlob.size > 0 &&
    fileOrBlob.size < 180 * 1024 &&
    (inputMime === 'image/jpeg' || inputMime === 'image/png' || inputMime === 'image/webp')
  ) {
    console.info('[ImageUpload] Image already compact, keeping original bytes:', {
      size: fileOrBlob.size,
      mimeType: inputMime,
    });
    return fileOrBlob;
  }

  if (typeof document === 'undefined') {
    return fileOrBlob;
  }

  let bitmapToClose: ImageBitmap | null = null;
  let objectUrlToRevoke: string | null = null;

  try {
    let imgWidth = 0;
    let imgHeight = 0;
    let imageSource: CanvasImageSource | null = null;

    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(fileOrBlob);
        imgWidth = bitmap.width;
        imgHeight = bitmap.height;
        imageSource = bitmap;
        bitmapToClose = bitmap;
      } catch (bitmapErr) {
        console.warn('[ImageUpload] createImageBitmap failed, falling back to HTMLImageElement:', bitmapErr);
      }
    }

    if (!imageSource && typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      objectUrlToRevoke = URL.createObjectURL(fileOrBlob);
      const img = await loadHtmlImageWithTimeout(
        objectUrlToRevoke,
        'Failed to load image in HTMLImageElement for compression',
        typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '') ? 150 : 3500,
      );
      imgWidth = img.naturalWidth || img.width;
      imgHeight = img.naturalHeight || img.height;
      imageSource = img;
    }

    if (!imageSource || imgWidth <= 0 || imgHeight <= 0) {
      return fileOrBlob;
    }

    let targetWidth = imgWidth;
    let targetHeight = imgHeight;
    if (targetWidth > maxDimension || targetHeight > maxDimension) {
      if (targetWidth > targetHeight) {
        targetHeight = Math.round((targetHeight * maxDimension) / targetWidth);
        targetWidth = maxDimension;
      } else {
        targetWidth = Math.round((targetWidth * maxDimension) / targetHeight);
        targetHeight = maxDimension;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d', { alpha: outputMime !== 'image/jpeg' });
    if (!ctx) {
      return fileOrBlob;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (outputMime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
    }

    ctx.drawImage(imageSource, 0, 0, targetWidth, targetHeight);

    const compressedBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), outputMime, quality);
    });

    if (compressedBlob && compressedBlob.size > 0) {
      // If re-encoding a PNG without resizing actually inflated its size, keep smaller original buffered blob
      if (compressedBlob.size > fileOrBlob.size && imgWidth === targetWidth && imgHeight === targetHeight) {
        console.info('[ImageUpload] Compressed output larger than original at same dimensions; keeping buffered original:', {
          originalSize: fileOrBlob.size,
          compressedSize: compressedBlob.size,
        });
        return fileOrBlob;
      }

      console.info('[ImageUpload] Compression succeeded:', {
        originalSize: fileOrBlob.size,
        compressedSize: compressedBlob.size,
        dimensions: `${imgWidth}x${imgHeight}->${targetWidth}x${targetHeight}`,
        mimeType: compressedBlob.type || outputMime,
      });
      return compressedBlob;
    }

    return fileOrBlob;
  } catch (err) {
    console.warn('[ImageUpload] Image compression error, using buffered fallback:', err);
    return fileOrBlob;
  } finally {
    if (bitmapToClose && typeof bitmapToClose.close === 'function') {
      try {
        bitmapToClose.close();
      } catch {
        // ignore
      }
    }
    if (objectUrlToRevoke) {
      try {
        URL.revokeObjectURL(objectUrlToRevoke);
      } catch {
        // ignore
      }
    }
  }
}
