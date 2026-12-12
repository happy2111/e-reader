import type { ProgressPayload } from '../api/booksApi';
import type { BookItem, ChapterItem } from '../data/mockBooks';

const DB_NAME = 'ereader-offline-db';
const DB_VERSION = 2;
export const ASSET_CACHE_NAME = 'ereader-assets-v1';

interface CachedBookRecord {
  id: string;
  title: string;
  author: string;
  progress: number;
  cover: string | null;
  totalChapters: number;
  isRemote: boolean;
  savedOfflineAt: string;
  sizeBytes: number;
}

interface CachedChaptersRecord {
  bookId: string;
  chapters: ChapterItem[];
  savedAt: string;
}

export interface PendingProgressRecord extends ProgressPayload {
  bookId: string;
}

export interface SyncSnapshotRecord extends ProgressPayload {
  bookId: string;
  synced: boolean;
  savedAt: string;
}

export interface ReadingMarkerRecord {
  bookId: string;
  chapterIndex: number;
  blockIndex: number;
  startOffset: number;
  endOffset: number;
  snippet: string;
  savedAt: string;
}

export interface StorageEstimateInfo {
  remainingBytes: number;
  usageBytes: number;
  quotaBytes: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) {
        db.createObjectStore('books', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('chapters')) {
        db.createObjectStore('chapters', { keyPath: 'bookId' });
      }
      if (!db.objectStoreNames.contains('pendingProgress')) {
        db.createObjectStore('pendingProgress', { keyPath: 'bookId' });
      }
      if (!db.objectStoreNames.contains('syncSnapshot')) {
        db.createObjectStore('syncSnapshot', { keyPath: 'bookId' });
      }
      if (!db.objectStoreNames.contains('readingMarkers')) {
        db.createObjectStore('readingMarkers', { keyPath: 'bookId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txRequest<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = run(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function getOfflineBooks(): Promise<BookItem[]> {
  try {
    const rows = await txRequest<CachedBookRecord[]>('books', 'readonly', (s) => s.getAll());
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      author: r.author,
      progress: r.progress,
      cover: r.cover,
      chapters: [],
      isRemote: r.isRemote,
      totalChapters: r.totalChapters,
      offlineSaved: true,
    }));
  } catch {
    return [];
  }
}

export async function getOfflineBookIds(): Promise<Set<string>> {
  try {
    const keys = await txRequest<IDBValidKey[]>('books', 'readonly', (s) => s.getAllKeys());
    return new Set(keys.map(String));
  } catch {
    return new Set();
  }
}

export async function saveCachedBookChapters(
  book: BookItem,
  chapters: ChapterItem[],
  extraBytes = 0,
): Promise<void> {
  try {
    const htmlBytes = chapters.reduce(
      (sum, ch) => sum + new Blob([ch.title, ch.html]).size,
      0,
    );
    const now = new Date().toISOString();
    await txRequest('chapters', 'readwrite', (s) =>
      s.put({ bookId: book.id, chapters, savedAt: now } satisfies CachedChaptersRecord),
    );
    await txRequest('books', 'readwrite', (s) =>
      s.put({
        id: book.id,
        title: book.title,
        author: book.author,
        progress: book.progress,
        cover: book.cover,
        totalChapters: book.totalChapters ?? chapters.length,
        isRemote: Boolean(book.isRemote),
        savedOfflineAt: now,
        sizeBytes: htmlBytes + extraBytes,
      } satisfies CachedBookRecord),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function getCachedBookChapters(bookId: string): Promise<ChapterItem[] | null> {
  try {
    const record = await txRequest<CachedChaptersRecord | undefined>('chapters', 'readonly', (s) =>
      s.get(bookId),
    );
    return record?.chapters ?? null;
  } catch {
    return null;
  }
}

function collectAssetUrls(book: BookItem, chapters: ChapterItem[]): string[] {
  const urls = new Set<string>();
  if (book.cover && !book.cover.startsWith('data:')) {
    urls.add(book.cover);
  }
  const parser = new DOMParser();
  for (const ch of chapters) {
    const doc = parser.parseFromString(ch.html, 'text/html');
    for (const el of Array.from(doc.querySelectorAll('img[src], source[src], video[poster]'))) {
      const src = el.getAttribute('src') || el.getAttribute('poster');
      if (src && !src.startsWith('data:')) {
        urls.add(src);
      }
    }
  }
  return Array.from(urls);
}

export async function cacheBookForOffline(
  book: BookItem,
  chapters: ChapterItem[],
): Promise<void> {
  let assetBytes = 0;
  if ('caches' in window) {
    try {
      const cache = await caches.open(ASSET_CACHE_NAME);
      const urls = collectAssetUrls(book, chapters);
      await Promise.all(
        urls.map(async (url) => {
          try {
            const res = await fetch(url);
            if (res.ok) {
              const clone = res.clone();
              const buf = await clone.arrayBuffer();
              assetBytes += buf.byteLength;
              await cache.put(url, res);
            }
          } catch {
            // Skip individual asset errors
          }
        }),
      );
    } catch {
      // Cache Storage unavailable
    }
  }
  await saveCachedBookChapters(book, chapters, assetBytes);
}

export async function removeOfflineBook(bookId: string): Promise<void> {
  try {
    await txRequest('books', 'readwrite', (s) => s.delete(bookId));
    await txRequest('chapters', 'readwrite', (s) => s.delete(bookId));
    if ('caches' in window) {
      const cache = await caches.open(ASSET_CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter((req) => req.url.includes(`/api/books/${encodeURIComponent(bookId)}/`))
          .map((req) => cache.delete(req)),
      );
    }
  } catch {
    // Ignore cleanup errors
  }
}

export async function enqueuePendingProgress(
  bookId: string,
  payload: ProgressPayload,
): Promise<void> {
  try {
    await txRequest('pendingProgress', 'readwrite', (s) =>
      s.put({ ...payload, bookId } satisfies PendingProgressRecord),
    );
  } catch {
    // Ignore
  }
}

export async function clearPendingProgress(bookId: string): Promise<void> {
  try {
    await txRequest('pendingProgress', 'readwrite', (s) => s.delete(bookId));
  } catch {
    // Ignore
  }
}

export async function getAllPendingProgress(): Promise<PendingProgressRecord[]> {
  try {
    return await txRequest<PendingProgressRecord[]>('pendingProgress', 'readonly', (s) => s.getAll());
  } catch {
    return [];
  }
}

export async function getPendingProgressForBook(
  bookId: string,
): Promise<PendingProgressRecord | null> {
  try {
    const rec = await txRequest<PendingProgressRecord | undefined>(
      'pendingProgress',
      'readonly',
      (s) => s.get(bookId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function saveSyncSnapshot(
  bookId: string,
  payload: ProgressPayload,
  synced: boolean,
): Promise<void> {
  try {
    await txRequest('syncSnapshot', 'readwrite', (s) =>
      s.put({
        ...payload,
        bookId,
        synced,
        savedAt: new Date().toISOString(),
      } satisfies SyncSnapshotRecord),
    );
  } catch {
    // Ignore
  }
}

export async function getSyncSnapshot(bookId: string): Promise<SyncSnapshotRecord | null> {
  try {
    const rec = await txRequest<SyncSnapshotRecord | undefined>(
      'syncSnapshot',
      'readonly',
      (s) => s.get(bookId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function getReadingMarker(bookId: string): Promise<ReadingMarkerRecord | null> {
  try {
    const rec = await txRequest<ReadingMarkerRecord | undefined>(
      'readingMarkers',
      'readonly',
      (s) => s.get(bookId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function saveReadingMarker(marker: ReadingMarkerRecord): Promise<void> {
  try {
    await txRequest('readingMarkers', 'readwrite', (s) => s.put(marker));
  } catch {
    // Ignore
  }
}

export async function clearReadingMarker(bookId: string): Promise<void> {
  try {
    await txRequest('readingMarkers', 'readwrite', (s) => s.delete(bookId));
  } catch {
    // Ignore
  }
}

export async function getStorageEstimate(): Promise<StorageEstimateInfo | null> {
  if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
    return null;
  }
  try {
    const est = await navigator.storage.estimate();
    const quota = est.quota ?? 0;
    const usage = est.usage ?? 0;
    if (quota <= 0) return null;
    return {
      remainingBytes: Math.max(0, quota - usage),
      usageBytes: usage,
      quotaBytes: quota,
    };
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  const formatted = value >= 10 || unitIndex <= 1 ? value.toFixed(0) : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
}
