import { useCallback, useEffect, useState } from 'react';
import {
  deleteRemoteBook,
  fetchRemoteBooks,
  fetchRemoteChapters,
  saveRemoteProgress,
  uploadRemoteEpub,
} from './api/booksApi';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import type { BookItem } from './data/mockBooks';
import { followPointerLight } from './lensglass/index.js';
import {
  cacheBookForOffline,
  clearPendingProgress,
  clearReadingMarker,
  getAllPendingProgress,
  getOfflineBookIds,
  getOfflineBooks,
  getStorageEstimate,
  removeOfflineBook,
  saveSyncSnapshot,
  type StorageEstimateInfo,
} from './offline/offlineDb';

export function App() {
  const [books, setBooks] = useState<BookItem[]>([]);
  const [backendOnline, setBackendOnline] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => new Set());
  const [savingOfflineId, setSavingOfflineId] = useState<string | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateInfo | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeBook, setActiveBook] = useState<BookItem | null>(null);

  const isOffline = browserOffline || !backendOnline;

  useEffect(() => {
    const stop = followPointerLight();
    return () => stop();
  }, []);

  const refreshStorageAndOfflineIds = useCallback(async () => {
    const [ids, est] = await Promise.all([getOfflineBookIds(), getStorageEstimate()]);
    setOfflineIds(ids);
    setStorageEstimate(est);
  }, []);

  const flushPendingQueue = useCallback(async () => {
    const pending = await getAllPendingProgress();
    if (pending.length === 0) return;
    await Promise.all(
      pending.map(async (item) => {
        const ok = await saveRemoteProgress(item.bookId, {
          chapterIndex: item.chapterIndex,
          blockIndex: item.blockIndex,
          charOffset: item.charOffset,
          percentage: item.percentage,
          cfi: item.cfi ?? null,
          updatedAt: item.updatedAt,
        });
        if (ok) {
          await clearPendingProgress(item.bookId);
          await saveSyncSnapshot(item.bookId, item, true);
        }
      }),
    );
  }, []);

  const syncBooksFromServer = useCallback(async () => {
    await flushPendingQueue();
    const remote = await fetchRemoteBooks();
    if (remote !== null) {
      setBooks(remote);
      setBackendOnline(true);
    } else {
      setBackendOnline(false);
      const cached = await getOfflineBooks();
      if (cached.length > 0) {
        setBooks(cached);
      }
    }
    await refreshStorageAndOfflineIds();
  }, [flushPendingQueue, refreshStorageAndOfflineIds]);

  useEffect(() => {
    let active = true;

    async function initialLoad() {
      const [ids, est, cachedEarly] = await Promise.all([
        getOfflineBookIds(),
        getStorageEstimate(),
        getOfflineBooks(),
      ]);
      if (!active) return;
      setOfflineIds(ids);
      setStorageEstimate(est);
      if (cachedEarly.length > 0) {
        setBooks(cachedEarly);
      }

      await flushPendingQueue();
      const remote = await fetchRemoteBooks();
      if (!active) return;

      if (remote !== null) {
        setBooks(remote);
        setBackendOnline(true);
        setErrorMessage(null);
      } else {
        setBackendOnline(false);
        const cached = await getOfflineBooks();
        if (!active) return;
        if (cached.length > 0) {
          setBooks(cached);
        } else {
          setErrorMessage('Нет связи с сервером — не удалось загрузить общую библиотеку');
        }
      }
    }

    void initialLoad();

    const onOnline = () => {
      setBrowserOffline(false);
      void syncBooksFromServer();
    };
    const onOffline = () => {
      setBrowserOffline(true);
      void refreshStorageAndOfflineIds();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushPendingQueue, syncBooksFromServer, refreshStorageAndOfflineIds]);

  useEffect(() => {
    if (activeBook) return;
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void syncBooksFromServer();
      }
    };
    const onFocus = () => {
      void syncBooksFromServer();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onFocus);
    };
  }, [activeBook, syncBooksFromServer]);

  const handleUploadFile = async (file: File) => {
    setErrorMessage(null);
    setUploading(true);
    try {
      const uploaded = await uploadRemoteEpub(file);
      setBackendOnline(true);
      setBooks((prev) => [uploaded, ...prev.filter((b) => b.id !== uploaded.id)]);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Не удалось загрузить EPUB на сервер',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    const target = books.find((b) => b.id === bookId);
    if (target?.isRemote && backendOnline) {
      const ok = await deleteRemoteBook(bookId);
      if (!ok) {
        setErrorMessage('Не удалось удалить книгу на сервере');
        return;
      }
    }
    await removeOfflineBook(bookId);
    await clearReadingMarker(bookId);
    setBooks((prev) => prev.filter((b) => b.id !== bookId));
    await refreshStorageAndOfflineIds();
  };

  const handleToggleOffline = async (book: BookItem) => {
    setErrorMessage(null);
    if (offlineIds.has(book.id)) {
      await removeOfflineBook(book.id);
      await refreshStorageAndOfflineIds();
      return;
    }

    setSavingOfflineId(book.id);
    try {
      let chapters = book.chapters;
      if (book.isRemote && book.totalChapters && book.totalChapters > 0) {
        const remoteChapters = await fetchRemoteChapters(book.id, book.totalChapters);
        if (!remoteChapters) {
          setErrorMessage('Не удалось скачать книгу для оффлайн-чтения');
          return;
        }
        chapters = remoteChapters;
      }
      await cacheBookForOffline(book, chapters);
      await refreshStorageAndOfflineIds();
    } finally {
      setSavingOfflineId(null);
    }
  };

  if (activeBook) {
    return (
      <ReaderView
        book={activeBook}
        onClose={() => {
          setActiveBook(null);
          void syncBooksFromServer();
        }}
      />
    );
  }

  return (
    <LibraryView
      books={books}
      isOffline={isOffline}
      offlineIds={offlineIds}
      savingOfflineId={savingOfflineId}
      storageEstimate={storageEstimate}
      uploading={uploading}
      errorMessage={errorMessage}
      onDismissError={() => setErrorMessage(null)}
      onOpenBook={(book) => setActiveBook(book)}
      onUploadFile={handleUploadFile}
      onDeleteBook={handleDeleteBook}
      onToggleOffline={handleToggleOffline}
    />
  );
}

export default App;
