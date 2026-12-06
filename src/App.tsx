import { useCallback, useEffect, useState } from 'react';
import { deleteRemoteBook, fetchRemoteBooks, uploadRemoteEpub } from './api/booksApi';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import { MOCK_BOOKS, type BookItem } from './data/mockBooks';
import { followPointerLight } from './lensglass/index.js';

export function App() {
  const [books, setBooks] = useState<BookItem[]>(MOCK_BOOKS);
  const [backendOnline, setBackendOnline] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeBook, setActiveBook] = useState<BookItem | null>(null);

  useEffect(() => {
    const stop = followPointerLight();
    return () => stop();
  }, []);

  const syncBooksFromServer = useCallback(async () => {
    const remote = await fetchRemoteBooks();
    if (remote !== null) {
      setBooks(remote);
      setBackendOnline(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchRemoteBooks().then((remote) => {
      if (active && remote !== null) {
        setBooks(remote);
        setBackendOnline(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleUploadFile = async (file: File) => {
    setErrorMessage(null);
    if (backendOnline) {
      setUploading(true);
      try {
        const uploaded = await uploadRemoteEpub(file);
        setBooks((prev) => [uploaded, ...prev]);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Не удалось загрузить EPUB');
      } finally {
        setUploading(false);
      }
      return;
    }

    try {
      setUploading(true);
      const uploaded = await uploadRemoteEpub(file);
      setBackendOnline(true);
      setBooks([uploaded]);
    } catch {
      const title = file.name.replace(/\.epub$/i, '') || 'Новая книга';
      const localBook: BookItem = {
        id: `local-${Date.now()}`,
        title,
        author: 'Локальный файл',
        progress: 0,
        cover: null,
        chapters: [
          {
            title,
            html: `<h1 data-block-index="0">${title}</h1><p data-block-index="1">Не удалось подключиться к серверу, книга открыта локально.</p>`,
          },
        ],
      };
      setBooks((prev) => [localBook, ...prev]);
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    const target = books.find((b) => b.id === bookId);
    if (target?.isRemote) {
      const ok = await deleteRemoteBook(bookId);
      if (!ok) {
        setErrorMessage('Не удалось удалить книгу на сервере');
        return;
      }
    }
    setBooks((prev) => prev.filter((b) => b.id !== bookId));
  };

  if (activeBook) {
    return (
      <ReaderView
        book={activeBook}
        onClose={() => {
          setActiveBook(null);
          if (backendOnline) {
            void syncBooksFromServer();
          }
        }}
      />
    );
  }

  return (
    <LibraryView
      books={books}
      uploading={uploading}
      errorMessage={errorMessage}
      onDismissError={() => setErrorMessage(null)}
      onOpenBook={(book) => setActiveBook(book)}
      onUploadFile={handleUploadFile}
      onDeleteBook={handleDeleteBook}
    />
  );
}

export default App;
