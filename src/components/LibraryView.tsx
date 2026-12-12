import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { BookItem } from '../data/mockBooks';
import { formatBytes, type StorageEstimateInfo } from '../offline/offlineDb';
import { LiquidGlass } from './LiquidGlass';

interface LibraryViewProps {
  books: BookItem[];
  isOffline: boolean;
  offlineIds: Set<string>;
  savingOfflineId: string | null;
  storageEstimate: StorageEstimateInfo | null;
  uploading?: boolean;
  errorMessage?: string | null;
  onDismissError?: () => void;
  onOpenBook: (book: BookItem) => void;
  onUploadFile: (file: File) => void;
  onDeleteBook: (bookId: string) => void;
  onToggleOffline: (book: BookItem) => void;
}

const SEARCH_PILL_PARAMS = {
  frost: 8,
  veil: 0.34,
  refraction: 1.0,
  dispersion: 0.3,
  specular: 0.85,
  bezel: 18,
  thickness: 16,
};

const UPLOAD_BTN_PARAMS = {
  frost: 6,
  veil: 0.28,
  refraction: 1.15,
  dispersion: 0.4,
  specular: 0.95,
  bezel: 18,
  thickness: 18,
};

export function LibraryView({
  books,
  isOffline,
  offlineIds,
  savingOfflineId,
  storageEstimate,
  uploading = false,
  errorMessage = null,
  onDismissError,
  onOpenBook,
  onUploadFile,
  onDeleteBook,
  onToggleOffline,
}: LibraryViewProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const overscrollAccumRef = useRef(0);
  const overscrollTimerRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);

  const filteredBooks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) => b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q),
    );
  }, [books, query]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    window.setTimeout(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    }, 30);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    searchInputRef.current?.blur();
  }, []);

  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (window.scrollY <= 0 && event.deltaY < 0) {
        overscrollAccumRef.current += Math.abs(event.deltaY);
        if (overscrollTimerRef.current) window.clearTimeout(overscrollTimerRef.current);
        overscrollTimerRef.current = window.setTimeout(() => {
          overscrollAccumRef.current = 0;
        }, 250);
        if (overscrollAccumRef.current >= 35) {
          overscrollAccumRef.current = 0;
          openSearch();
        }
      } else {
        overscrollAccumRef.current = 0;
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      touchStartYRef.current =
        window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (touchStartYRef.current === null || window.scrollY > 0 || event.touches.length !== 1) {
        return;
      }
      if (event.touches[0].clientY - touchStartYRef.current > 45) {
        touchStartYRef.current = null;
        openSearch();
      }
    };

    const onScroll = () => {
      if (window.scrollY > 40 && query.trim() === '') {
        closeSearch();
      }
    };

    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('scroll', onScroll);
    };
  }, [openSearch, closeSearch, query]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      onUploadFile(file);
      event.target.value = '';
    }
  };

  return (
    <div className="library-root">
      {searchOpen && (
        <>
          <LiquidGlass
            className="library-search-pill"
            preset="regular"
            tone="dark"
            interactive={false}
            radius={22}
            params={SEARCH_PILL_PARAMS}
          >
            <input
              ref={searchInputRef}
              className="library-search-input"
              type="search"
              placeholder="Поиск"
              aria-label="Поиск книг"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQuery('');
                  closeSearch();
                }
              }}
            />
          </LiquidGlass>

          <LiquidGlass
            as="button"
            className="library-upload-circle"
            preset="regular"
            tone="dark"
            interactive
            radius={22}
            params={UPLOAD_BTN_PARAMS}
            ariaLabel="Загрузить EPUB"
            title="Загрузить EPUB"
            onClick={() => fileInputRef.current?.click()}
          >
            <span>{uploading ? '…' : '+'}</span>
          </LiquidGlass>
        </>
      )}

      {errorMessage && (
        <div className="library-error" onClick={onDismissError}>
          {errorMessage}
        </div>
      )}

      <input
        ref={fileInputRef}
        className="hidden-file-input"
        type="file"
        accept=".epub"
        onChange={handleFileChange}
      />

      <div className={`library-scene ${searchOpen ? 'has-search' : ''}`}>
        <main className="library-main">
          {filteredBooks.length > 0 ? (
            <section className="books-grid" aria-label="Книги">
              {filteredBooks.map((book) => {
                let displayProgress = book.progress;
                if (!book.isRemote) {
                  const saved = localStorage.getItem(`mock-progress-${book.id}`);
                  if (saved) {
                    try {
                      const parsed = JSON.parse(saved) as { percentage?: number };
                      if (typeof parsed.percentage === 'number') {
                        displayProgress = Math.round(parsed.percentage * 100);
                      }
                    } catch {
                      // Ignore invalid local storage
                    }
                  }
                }

                const isSavedOffline = offlineIds.has(book.id);
                const isSaving = savingOfflineId === book.id;

                return (
                  <article
                    key={book.id}
                    className="book-card"
                    onClick={() => onOpenBook(book)}
                  >
                    <div className="cover-wrap">
                      {book.cover ? (
                        <img className="cover-img" src={book.cover} alt={book.title} />
                      ) : (
                        <div className="cover-fallback">{book.title}</div>
                      )}
                      <button
                        className={`offline-btn ${isSavedOffline ? 'is-saved' : ''}`}
                        type="button"
                        aria-label={isSavedOffline ? 'Удалить из оффлайна' : 'Сохранить оффлайн'}
                        title={isSavedOffline ? 'Сохранено оффлайн' : 'Сохранить оффлайн'}
                        disabled={isSaving}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleOffline(book);
                        }}
                      >
                        {isSaving ? '…' : isSavedOffline ? '✓' : '↓'}
                      </button>
                      <button
                        className="delete-btn"
                        type="button"
                        aria-label="Удалить"
                        onClick={(event) => {
                          event.stopPropagation();
                          onDeleteBook(book.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                    <h2 className="book-title">{book.title}</h2>
                    <p className="book-author">{book.author}</p>
                    <div className="progress-row">
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${displayProgress}%` }} />
                      </div>
                      <span className="progress-value">{displayProgress}%</span>
                    </div>
                  </article>
                );
              })}
            </section>
          ) : (
            <div className="empty-state">
              {query.trim() ? (
                <span>Нет книг</span>
              ) : (
                <button
                  type="button"
                  className="empty-upload-btn"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? 'Загрузка…' : '+ Загрузить EPUB'}
                </button>
              )}
            </div>
          )}
        </main>

        {isOffline && (
          <footer className="library-footer">
            <span>Оффлайн</span>
            <span>
              {storageEstimate
                ? `Осталось ${formatBytes(storageEstimate.remainingBytes)}`
                : 'Хранилище: нет данных'}
            </span>
          </footer>
        )}
      </div>
    </div>
  );
}
