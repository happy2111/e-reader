import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import {
  fetchRemoteChapters,
  fetchRemoteProgress,
  saveRemoteProgress,
  type ProgressPayload,
} from '../api/booksApi';
import type { BookItem, ChapterItem, ReaderSettings } from '../data/mockBooks';
import {
  clearPendingProgress,
  enqueuePendingProgress,
  getCachedBookChapters,
  getPendingProgressForBook,
  getSyncSnapshot,
  saveCachedBookChapters,
  saveSyncSnapshot,
  type SyncSnapshotRecord,
} from '../offline/offlineDb';
import { LiquidGlass } from './LiquidGlass';

interface ReaderViewProps {
  book: BookItem;
  onClose: () => void;
}

const SETTINGS_KEY = 'mock-reader-settings';

const CIRCLE_GLASS_PARAMS = {
  frost: 6,
  veil: 0.28,
  refraction: 1.15,
  dispersion: 0.4,
  specular: 0.95,
  bezel: 18,
  thickness: 18,
};

const POPOVER_GLASS_PARAMS = {
  frost: 14,
  veil: 0.48,
  refraction: 1.05,
  dispersion: 0.35,
  specular: 0.85,
  shadow: 0.32,
};

const SHEET_GLASS_PARAMS = {
  frost: 18,
  veil: 0.56,
  refraction: 1.0,
  dispersion: 0.25,
  specular: 0.75,
  shadow: 0.36,
};

function loadInitialSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      return {
        fontSize: 19,
        fontFamily: 'serif',
        lineHeight: 1.56,
        twoColumn: false,
        ...JSON.parse(raw),
      };
    }
  } catch {
    // Ignore storage error
  }
  return { fontSize: 19, fontFamily: 'serif', lineHeight: 1.56, twoColumn: false };
}

function loadLocalSavedPosition(book: BookItem): { chapterIndex: number; chapterPage: number } {
  if (book.isRemote || book.chapters.length === 0) {
    return { chapterIndex: 0, chapterPage: 0 };
  }
  try {
    const raw = localStorage.getItem(`mock-progress-${book.id}`);
    if (raw) {
      const parsed = JSON.parse(raw) as { chapterIndex?: number; chapterPage?: number };
      if (typeof parsed.chapterIndex === 'number') {
        return {
          chapterIndex: Math.max(0, Math.min(parsed.chapterIndex, book.chapters.length - 1)),
          chapterPage: Math.max(0, parsed.chapterPage || 0),
        };
      }
    }
  } catch {
    // Ignore invalid local storage
  }
  return { chapterIndex: 0, chapterPage: 0 };
}

function findRangeAtCharOffset(blockEl: HTMLElement, targetOffset: number): Range | null {
  if (targetOffset <= 0) return null;
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let remaining = targetOffset;
  let currentNode = walker.nextNode() as Text | null;
  while (currentNode) {
    const len = currentNode.textContent?.length ?? 0;
    if (remaining <= len) {
      const range = document.createRange();
      range.setStart(currentNode, remaining);
      range.setEnd(currentNode, remaining);
      return range;
    }
    remaining -= len;
    currentNode = walker.nextNode() as Text | null;
  }
  return null;
}

function getCaretPositionFromPoint(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

function extractSavedLineSnippet(
  chapters: ChapterItem[],
  chapterIndex: number,
  blockIndex: number,
  charOffset: number,
): string {
  const chapter = chapters[chapterIndex];
  if (!chapter?.html) return '';
  const doc = new DOMParser().parseFromString(chapter.html, 'text/html');
  const blockEl = doc.querySelector(`[data-block-index="${blockIndex}"]`);
  const fullText = blockEl?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  if (!fullText) return '';
  const start = Math.max(0, Math.min(charOffset, Math.max(0, fullText.length - 1)));
  const slice = fullText.slice(start, start + 110).trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = start + 110 < fullText.length ? '…' : '';
  return `${prefix}${slice}${suffix}`;
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function ReaderView({ book, onClose }: ReaderViewProps) {
  const [chapters, setChapters] = useState<ChapterItem[]>(book.chapters);
  const [loadingRemote, setLoadingRemote] = useState(
    Boolean(book.isRemote && book.chapters.length === 0),
  );
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(loadInitialSettings);
  const [currentChapterIndex, setCurrentChapterIndex] = useState(
    () => loadLocalSavedPosition(book).chapterIndex,
  );
  const [currentChapterPage, setCurrentChapterPage] = useState(
    () => loadLocalSavedPosition(book).chapterPage,
  );
  const [chapterPageCounts, setChapterPageCounts] = useState<number[]>([1]);
  const [totalBookPages, setTotalBookPages] = useState(1);
  const [pageWidth, setPageWidth] = useState(0);
  const [colGap, setColGap] = useState(48);

  const [hudOpen, setHudOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncSnapshot, setSyncSnapshot] = useState<SyncSnapshotRecord | null>(null);
  const [livePositionPreview, setLivePositionPreview] = useState<{
    chapterIndex: number;
    blockIndex: number;
    charOffset: number;
    percentage: number;
  } | null>(null);
  const [guideActive, setGuideActive] = useState(false);
  const [guideY, setGuideY] = useState(() => Math.round(window.innerHeight * 0.45));

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const columnsRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const targetBlockRef = useRef<{
    chapterIndex: number;
    blockIndex: number;
    charOffset: number;
  } | null>(null);
  const pendingProgressRef = useRef<ProgressPayload | null>(null);

  useEffect(() => {
    let active = true;
    getSyncSnapshot(book.id).then((snap) => {
      if (active && snap) setSyncSnapshot(snap);
    });
    return () => {
      active = false;
    };
  }, [book.id]);

  useEffect(() => {
    if (!book.isRemote || !book.totalChapters || book.totalChapters <= 0) {
      return;
    }
    let active = true;

    Promise.all([
      fetchRemoteChapters(book.id, book.totalChapters),
      fetchRemoteProgress(book.id),
      getCachedBookChapters(book.id),
      getPendingProgressForBook(book.id),
    ]).then(([remoteChapters, remoteProgress, cachedChapters, pendingLocal]) => {
      if (!active) return;
      setLoadingRemote(false);

      const resolvedChapters =
        remoteChapters && remoteChapters.length > 0 ? remoteChapters : cachedChapters;
      if (resolvedChapters && resolvedChapters.length > 0) {
        setChapters(resolvedChapters);
        setRemoteError(null);
        if (remoteChapters && remoteChapters.length > 0) {
          void saveCachedBookChapters(book, remoteChapters);
        }
      } else {
        setRemoteError('Книга недоступна оффлайн и не загружена с сервера');
      }

      const usePending =
        pendingLocal &&
        (!remoteProgress ||
          !remoteProgress.updatedAt ||
          pendingLocal.updatedAt >= remoteProgress.updatedAt);
      const chosenProgress = usePending ? pendingLocal : remoteProgress;

      if (chosenProgress) {
        setCurrentChapterIndex(
          Math.max(0, Math.min(chosenProgress.chapterIndex, (resolvedChapters?.length || 1) - 1)),
        );
        targetBlockRef.current = {
          chapterIndex: chosenProgress.chapterIndex,
          blockIndex: chosenProgress.blockIndex,
          charOffset: chosenProgress.charOffset || 0,
        };
        const snap: SyncSnapshotRecord = {
          ...chosenProgress,
          bookId: book.id,
          synced: !usePending,
          savedAt: new Date().toISOString(),
        };
        setSyncSnapshot(snap);
        void saveSyncSnapshot(book.id, chosenProgress, !usePending);
      }
    });

    return () => {
      active = false;
    };
  }, [book]);

  const applyRootTypography = useCallback((nextSettings: ReaderSettings) => {
    const root = document.documentElement;
    root.style.setProperty('--font-size', `${nextSettings.fontSize}px`);
    root.style.setProperty('--line-height', String(nextSettings.lineHeight));
    root.style.setProperty(
      '--font-family',
      nextSettings.fontFamily === 'sans'
        ? '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif'
        : 'Georgia, "Times New Roman", serif',
    );
    const useTwoCol = nextSettings.twoColumn && window.innerWidth >= 1024;
    document.body.classList.toggle('two-column', useTwoCol);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));
    return useTwoCol;
  }, []);

  useEffect(() => {
    return () => {
      document.body.classList.remove('two-column');
    };
  }, []);

  const measureChapters = useCallback(
    (useTwoCol: boolean) => {
      const viewport = viewportRef.current;
      const measure = measureRef.current;
      const columns = columnsRef.current;
      if (!viewport || !measure || !columns || chapters.length === 0) return;

      viewport.style.width = '100%';
      const rect = viewport.getBoundingClientRect();
      const gap = useTwoCol ? 56 : 48;
      document.documentElement.style.setProperty('--col-gap', `${gap}px`);

      const rawWidth = Math.max(240, Math.floor(rect.width));
      const colWidth = useTwoCol ? Math.floor((rawWidth - gap) / 2) : rawWidth;
      const exactPageWidth = useTwoCol ? colWidth * 2 + gap : colWidth;

      viewport.style.width = `${exactPageWidth}px`;
      columns.style.columnWidth = `${colWidth}px`;
      columns.style.columnGap = `${gap}px`;

      measure.style.width = `${exactPageWidth}px`;
      measure.style.height = `${rect.height}px`;
      measure.style.columnWidth = `${colWidth}px`;
      measure.style.columnGap = `${gap}px`;

      const stride = exactPageWidth + gap;
      const counts = chapters.map((ch) => {
        measure.innerHTML = ch.html;
        return Math.max(1, Math.round((measure.scrollWidth + gap) / stride));
      });
      measure.innerHTML = '';

      setColGap(gap);
      setPageWidth(exactPageWidth);
      setChapterPageCounts(counts);
      const total = counts.reduce((acc, n) => acc + n, 0);
      setTotalBookPages(Math.max(1, total));
    },
    [chapters],
  );

  useLayoutEffect(() => {
    const useTwoCol = applyRootTypography(settings);
    measureChapters(useTwoCol);
  }, [settings, chapters, applyRootTypography, measureChapters]);

  useEffect(() => {
    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const useTwoCol = applyRootTypography(settings);
        measureChapters(useTwoCol);
      }, 120);
    };
    window.addEventListener('resize', onResize);
    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
    };
  }, [settings, applyRootTypography, measureChapters]);

  useEffect(() => {
    const pending = targetBlockRef.current;
    if (!pending || pageWidth <= 0 || pending.chapterIndex !== currentChapterIndex) return;
    const columns = columnsRef.current;
    const viewport = viewportRef.current;
    if (!columns || !viewport) return;

    const el = columns.querySelector(`[data-block-index="${pending.blockIndex}"]`) as HTMLElement | null;
    if (el) {
      const range = findRangeAtCharOffset(el, pending.charOffset);
      const targetRect = range ? range.getBoundingClientRect() : el.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      const stride = pageWidth + colGap;
      const relativeX = targetRect.left - vpRect.left + currentChapterPage * stride;
      const computedPage = Math.max(0, Math.floor(relativeX / stride));
      setCurrentChapterPage(
        Math.min(computedPage, (chapterPageCounts[currentChapterIndex] || 1) - 1),
      );
    }
    targetBlockRef.current = null;
  }, [pageWidth, colGap, currentChapterIndex, currentChapterPage, chapterPageCounts]);

  const getGlobalPageNumber = useCallback(() => {
    let sum = 0;
    for (let i = 0; i < currentChapterIndex; i++) {
      sum += chapterPageCounts[i] || 1;
    }
    return sum + currentChapterPage + 1;
  }, [currentChapterIndex, currentChapterPage, chapterPageCounts]);

  const detectVisiblePosition = useCallback((): { blockIndex: number; charOffset: number } => {
    const columns = columnsRef.current;
    const viewport = viewportRef.current;
    if (!columns || !viewport) return { blockIndex: 0, charOffset: 0 };
    const vpRect = viewport.getBoundingClientRect();

    const caret = getCaretPositionFromPoint(vpRect.left + 16, vpRect.top + 28);
    if (caret) {
      const parentEl =
        caret.node.nodeType === Node.ELEMENT_NODE
          ? (caret.node as HTMLElement)
          : caret.node.parentElement;
      const blockEl = parentEl?.closest?.('[data-block-index]') as HTMLElement | null;
      if (blockEl && columns.contains(blockEl)) {
        const blockIndex = Number(blockEl.getAttribute('data-block-index') || 0);
        try {
          const r = document.createRange();
          r.setStart(blockEl, 0);
          r.setEnd(caret.node, caret.offset);
          return { blockIndex, charOffset: r.toString().length };
        } catch {
          return { blockIndex, charOffset: 0 };
        }
      }
    }

    const blocks = Array.from(columns.querySelectorAll('[data-block-index]')) as HTMLElement[];
    for (const el of blocks) {
      const r = el.getBoundingClientRect();
      if (r.right > vpRect.left + 8 && r.left < vpRect.right - 8) {
        return { blockIndex: Number(el.getAttribute('data-block-index') || 0), charOffset: 0 };
      }
    }
    return { blockIndex: 0, charOffset: 0 };
  }, []);

  const persistProgressPayload = useCallback(
    async (payload: ProgressPayload) => {
      if (!book.isRemote) {
        const snap: SyncSnapshotRecord = {
          ...payload,
          bookId: book.id,
          synced: false,
          savedAt: new Date().toISOString(),
        };
        setSyncSnapshot(snap);
        await saveSyncSnapshot(book.id, payload, false);
        return false;
      }

      const ok = await saveRemoteProgress(book.id, payload);
      if (ok) {
        await clearPendingProgress(book.id);
      } else {
        await enqueuePendingProgress(book.id, payload);
      }
      const snap: SyncSnapshotRecord = {
        ...payload,
        bookId: book.id,
        synced: ok,
        savedAt: new Date().toISOString(),
      };
      setSyncSnapshot(snap);
      await saveSyncSnapshot(book.id, payload, ok);
      return ok;
    },
    [book.id, book.isRemote],
  );

  useEffect(() => {
    if (pageWidth <= 0 || loadingRemote || chapters.length === 0) return;
    const globalPage = getGlobalPageNumber();
    const percentage = totalBookPages > 1 ? (globalPage - 1) / (totalBookPages - 1) : 1;

    localStorage.setItem(
      `mock-progress-${book.id}`,
      JSON.stringify({
        chapterIndex: currentChapterIndex,
        chapterPage: currentChapterPage,
        percentage,
      }),
    );

    const { blockIndex, charOffset } = detectVisiblePosition();
    const payload: ProgressPayload = {
      chapterIndex: currentChapterIndex,
      blockIndex,
      charOffset,
      percentage,
      updatedAt: new Date().toISOString(),
    };
    pendingProgressRef.current = payload;

    const timer = window.setTimeout(() => {
      if (pendingProgressRef.current) {
        const toSend = pendingProgressRef.current;
        pendingProgressRef.current = null;
        void persistProgressPayload(toSend);
      }
    }, 600);

    return () => window.clearTimeout(timer);
  }, [
    book.id,
    loadingRemote,
    chapters.length,
    currentChapterIndex,
    currentChapterPage,
    totalBookPages,
    pageWidth,
    getGlobalPageNumber,
    detectVisiblePosition,
    persistProgressPayload,
  ]);

  useEffect(() => {
    const flush = () => {
      if (pendingProgressRef.current) {
        const toSend = pendingProgressRef.current;
        pendingProgressRef.current = null;
        void persistProgressPayload(toSend);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [persistProgressPayload]);

  const openSyncModal = useCallback(() => {
    const globalPage = getGlobalPageNumber();
    const percentage = totalBookPages > 1 ? (globalPage - 1) / (totalBookPages - 1) : 1;
    const { blockIndex, charOffset } = detectVisiblePosition();
    setLivePositionPreview({
      chapterIndex: currentChapterIndex,
      blockIndex,
      charOffset,
      percentage,
    });
    setMenuOpen(false);
    setSyncOpen(true);
  }, [currentChapterIndex, totalBookPages, getGlobalPageNumber, detectVisiblePosition]);

  const handleManualSync = useCallback(async () => {
    setSyncBusy(true);
    try {
      const globalPage = getGlobalPageNumber();
      const percentage = totalBookPages > 1 ? (globalPage - 1) / (totalBookPages - 1) : 1;
      const { blockIndex, charOffset } = detectVisiblePosition();
      const payload: ProgressPayload = {
        chapterIndex: currentChapterIndex,
        blockIndex,
        charOffset,
        percentage,
        updatedAt: new Date().toISOString(),
      };
      pendingProgressRef.current = null;
      await persistProgressPayload(payload);
    } finally {
      setSyncBusy(false);
    }
  }, [
    currentChapterIndex,
    totalBookPages,
    getGlobalPageNumber,
    detectVisiblePosition,
    persistProgressPayload,
  ]);

  const handlePullFromServer = useCallback(async () => {
    if (!book.isRemote) return;
    setSyncBusy(true);
    try {
      const remoteProgress = await fetchRemoteProgress(book.id);
      if (!remoteProgress) return;
      await clearPendingProgress(book.id);
      const snap: SyncSnapshotRecord = {
        ...remoteProgress,
        bookId: book.id,
        synced: true,
        savedAt: new Date().toISOString(),
      };
      setSyncSnapshot(snap);
      await saveSyncSnapshot(book.id, remoteProgress, true);
      targetBlockRef.current = {
        chapterIndex: remoteProgress.chapterIndex,
        blockIndex: remoteProgress.blockIndex,
        charOffset: remoteProgress.charOffset || 0,
      };
      setCurrentChapterIndex(
        Math.max(0, Math.min(remoteProgress.chapterIndex, Math.max(0, chapters.length - 1))),
      );
      setSyncOpen(false);
    } finally {
      setSyncBusy(false);
    }
  }, [book.id, book.isRemote, chapters.length]);

  const goToGlobalPage = useCallback(
    (targetGlobalPage: number) => {
      let remaining = Math.max(1, Math.min(targetGlobalPage, totalBookPages)) - 1;
      for (let i = 0; i < chapters.length; i++) {
        const count = chapterPageCounts[i] || 1;
        if (remaining < count) {
          setCurrentChapterIndex(i);
          setCurrentChapterPage(remaining);
          return;
        }
        remaining -= count;
      }
    },
    [chapters.length, chapterPageCounts, totalBookPages],
  );

  const nextPage = useCallback(() => {
    const globalPage = getGlobalPageNumber();
    if (globalPage < totalBookPages) {
      goToGlobalPage(globalPage + 1);
    }
  }, [getGlobalPageNumber, totalBookPages, goToGlobalPage]);

  const prevPage = useCallback(() => {
    const globalPage = getGlobalPageNumber();
    if (globalPage > 1) {
      goToGlobalPage(globalPage - 1);
    }
  }, [getGlobalPageNumber, goToGlobalPage]);

  const toggleHud = useCallback((force?: boolean) => {
    setHudOpen((prev) => {
      const next = typeof force === 'boolean' ? force : !prev;
      if (!next) {
        setMenuOpen(false);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault();
        nextPage();
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        prevPage();
      } else if (event.key === 'Escape') {
        if (syncOpen) {
          setSyncOpen(false);
        } else if (settingsOpen) {
          setSettingsOpen(false);
        } else if (menuOpen) {
          setMenuOpen(false);
        } else if (guideActive) {
          setGuideActive(false);
        } else {
          toggleHud();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [nextPage, prevPage, syncOpen, settingsOpen, menuOpen, guideActive, toggleHud]);

  const updateGuidePosition = useCallback((clientY: number) => {
    const clamped = Math.max(60, Math.min(window.innerHeight - 60, clientY));
    setGuideY(clamped);
  }, []);

  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 1) {
      touchStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
  };

  const handleTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) nextPage();
      else prevPage();
    }
  };

  const handleViewportClick = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a[data-chapter-index]') as HTMLElement | null;
    if (anchor) {
      event.preventDefault();
      event.stopPropagation();
      const targetIdx = Number(anchor.getAttribute('data-chapter-index'));
      if (!Number.isNaN(targetIdx) && targetIdx >= 0 && targetIdx < chapters.length) {
        setCurrentChapterIndex(targetIdx);
        setCurrentChapterPage(0);
      }
      return;
    }

    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0) return;

    if (guideActive) {
      updateGuidePosition(event.clientY);
    }

    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    const relX = (event.clientX - rect.left) / rect.width;
    if (relX < 0.18) {
      prevPage();
    } else if (relX > 0.82) {
      nextPage();
    } else {
      toggleHud();
    }
  };

  const handleShellClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('#pageViewport')) return;
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0) return;

    if (guideActive) {
      updateGuidePosition(event.clientY);
    }

    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (event.clientX < rect.left) {
      prevPage();
    } else if (event.clientX > rect.right) {
      nextPage();
    } else {
      toggleHud();
    }
  };

  const currentChapter = chapters[currentChapterIndex] ?? { title: book.title, html: '' };
  const clampedChapterPage = Math.max(
    0,
    Math.min(currentChapterPage, (chapterPageCounts[currentChapterIndex] || 1) - 1),
  );
  const stride = pageWidth + colGap;
  const globalPage = getGlobalPageNumber();
  const chapterTotal = chapterPageCounts[currentChapterIndex] || 1;
  const remaining = Math.max(0, chapterTotal - 1 - clampedChapterPage);
  const bandHeight = Math.round(settings.fontSize * settings.lineHeight * 1.6);

  return (
    <div className="reader-root">
      <div
        className="reader-scene"
        onClick={handleShellClick}
        onMouseMove={(e) => {
          if (guideActive) updateGuidePosition(e.clientY);
        }}
      >
        <div className={`running-top ${hudOpen ? 'is-hidden' : ''}`}>{book.title}</div>

        <div className="stage">
          <div
            ref={viewportRef}
            id="pageViewport"
            className="page-viewport"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            onClick={handleViewportClick}
          >
            <div
              ref={columnsRef}
              className="page-columns"
              style={{ transform: `translateX(${-clampedChapterPage * stride}px)` }}
              dangerouslySetInnerHTML={{ __html: currentChapter.html }}
            />
          </div>
        </div>

        <div className={`running-bottom ${hudOpen ? 'is-hidden' : ''}`}>{globalPage}</div>

        {loadingRemote && <div className="reader-status">Загрузка…</div>}
        {remoteError && <div className="reader-status">{remoteError}</div>}

        {guideActive && (
          <>
            <div
              className="line-guide-top"
              style={{ height: `${Math.max(0, guideY - bandHeight / 2)}px` }}
            />
            <div
              className="line-guide-bottom"
              style={{ height: `${Math.max(0, window.innerHeight - (guideY + bandHeight / 2))}px` }}
            />
          </>
        )}

        {hudOpen && (
          <>
            <button
              type="button"
              className="hud-top-status hud-top-status-btn"
              onClick={(e) => {
                e.stopPropagation();
                openSyncModal();
              }}
              title="Посмотреть сохранённую позицию"
            >
              {remaining === 0 ? 'Последняя с. главы' : `${remaining} с. до конца главы`}
            </button>
            <div className="hud-bottom-scrubber">
              <input
                className="scrubber"
                type="range"
                min={1}
                max={totalBookPages}
                value={globalPage}
                aria-label="Страница"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => goToGlobalPage(Number(e.target.value))}
              />
              <span className="page-counter">
                {globalPage} из {totalBookPages}
              </span>
            </div>
          </>
        )}
      </div>

      <div ref={measureRef} className="page-measure" />

      {hudOpen && (
        <>
          <LiquidGlass
            as="button"
            className="glass-circle-btn glass-close-btn"
            preset="regular"
            tone="dark"
            interactive
            radius={22}
            params={CIRCLE_GLASS_PARAMS}
            ariaLabel="Закрыть"
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </LiquidGlass>

          <LiquidGlass
            as="button"
            className="glass-circle-btn glass-more-btn"
            preset="regular"
            tone="dark"
            interactive
            radius={22}
            params={CIRCLE_GLASS_PARAMS}
            ariaLabel="Меню"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
          >
            <svg viewBox="0 0 24 24">
              <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
              <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
              <circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none" />
            </svg>
          </LiquidGlass>
        </>
      )}

      {menuOpen && (
        <>
          <div className="glass-backdrop" onClick={() => setMenuOpen(false)} />
          <LiquidGlass
            className="glass-popover"
            preset="regular"
            tone="dark"
            interactive={false}
            radius={22}
            params={POPOVER_GLASS_PARAMS}
          >
            <div className="popover-list" role="menu">
              <button
                type="button"
                className={`popover-item ${guideActive ? 'is-active' : ''}`}
                onClick={() => {
                  setGuideActive((v) => !v);
                  setMenuOpen(false);
                }}
              >
                <svg viewBox="0 0 24 24">
                  <line x1="5" y1="6" x2="19" y2="6" />
                  <line x1="5" y1="10" x2="19" y2="10" />
                  <rect x="4" y="13" width="16" height="3" rx="1.5" fill="currentColor" stroke="none" />
                  <line x1="5" y1="19" x2="19" y2="19" />
                </svg>
                <span>Направляющая линия</span>
              </button>
              <button
                type="button"
                className="popover-item"
                onClick={openSyncModal}
              >
                <svg viewBox="0 0 24 24">
                  <path d="M21 12a9 9 0 0 1-15.4 6.4L3 16" />
                  <path d="M3 12a9 9 0 0 1 15.4-6.4L21 8" />
                  <polyline points="3 21 3 16 8 16" />
                  <polyline points="21 3 21 8 16 8" />
                </svg>
                <span>Позиция и синхронизация</span>
              </button>
              <button
                type="button"
                className="popover-item"
                onClick={() => {
                  setMenuOpen(false);
                  setSettingsOpen(true);
                }}
              >
                <span className="aa-glyph">АА</span>
                <span>Темы и настройки</span>
              </button>
            </div>
          </LiquidGlass>
        </>
      )}

      {syncOpen && (
        <>
          <div className="glass-backdrop dimmed" onClick={() => setSyncOpen(false)} />
          <LiquidGlass
            as="section"
            className="glass-sheet"
            preset="regular"
            tone="dark"
            interactive={false}
            radius={24}
            params={SHEET_GLASS_PARAMS}
          >
            <div className="sheet-header">
              <h2 className="sheet-title">Позиция и синхронизация</h2>
              <button
                type="button"
                className="sheet-close"
                aria-label="Закрыть"
                onClick={() => setSyncOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="sheet-body">
              {(() => {
                const fallbackPos = livePositionPreview ?? {
                  chapterIndex: currentChapterIndex,
                  blockIndex: 0,
                  charOffset: 0,
                  percentage: totalBookPages > 1 ? (globalPage - 1) / (totalBookPages - 1) : 1,
                };
                const pos = syncSnapshot ?? {
                  ...fallbackPos,
                  updatedAt: new Date().toISOString(),
                  synced: false,
                  savedAt: '',
                };
                const savedChapter = chapters[pos.chapterIndex];
                const snippet = extractSavedLineSnippet(
                  chapters,
                  pos.chapterIndex,
                  pos.blockIndex,
                  pos.charOffset,
                );
                const statusText = !book.isRemote
                  ? 'Локальный режим (без сервера)'
                  : pos.synced
                    ? `Синхронизировано · ${formatSyncTime(pos.updatedAt)}`
                    : `Ожидает сети (оффлайн) · ${formatSyncTime(pos.updatedAt)}`;

                return (
                  <>
                    <div className="sync-row">
                      <span className="setting-label">Статус</span>
                      <span className="sync-value">{statusText}</span>
                    </div>
                    <div className="sync-row">
                      <span className="setting-label">Глава</span>
                      <span className="sync-value">
                        {pos.chapterIndex + 1} — {savedChapter?.title || 'Глава'}
                      </span>
                    </div>
                    <div className="sync-row">
                      <span className="setting-label">Блок / Символ</span>
                      <span className="sync-value">
                        абз. #{pos.blockIndex} · симв. {pos.charOffset} ({Math.round(pos.percentage * 100)}%)
                      </span>
                    </div>
                    {snippet && (
                      <div className="sync-snippet">
                        <span className="sync-snippet-label">Сохранённая строка</span>
                        <p className="sync-snippet-text">«{snippet}»</p>
                      </div>
                    )}
                    <div className="sync-actions">
                      <button
                        type="button"
                        className="seg-btn is-active"
                        disabled={syncBusy}
                        onClick={() => void handleManualSync()}
                      >
                        {syncBusy ? 'Синхронизация…' : 'Синхронизировать сейчас'}
                      </button>
                      {book.isRemote && (
                        <button
                          type="button"
                          className="seg-btn"
                          disabled={syncBusy}
                          onClick={() => void handlePullFromServer()}
                        >
                          Загрузить с сервера
                        </button>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          </LiquidGlass>
        </>
      )}

      {settingsOpen && (
        <>
          <div className="glass-backdrop dimmed" onClick={() => setSettingsOpen(false)} />
          <LiquidGlass
            as="section"
            className="glass-sheet"
            preset="regular"
            tone="dark"
            interactive={false}
            radius={24}
            params={SHEET_GLASS_PARAMS}
          >
            <div className="sheet-header">
              <h2 className="sheet-title">Темы и настройки</h2>
              <button
                type="button"
                className="sheet-close"
                aria-label="Закрыть"
                onClick={() => setSettingsOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="sheet-body">
              <div className="setting-row">
                <span className="setting-label">Размер текста</span>
                <div className="segmented">
                  <button
                    type="button"
                    className="seg-btn"
                    onClick={() =>
                      setSettings((s) => ({ ...s, fontSize: Math.max(15, s.fontSize - 1) }))
                    }
                  >
                    А-
                  </button>
                  <span className="seg-value">{settings.fontSize}</span>
                  <button
                    type="button"
                    className="seg-btn"
                    onClick={() =>
                      setSettings((s) => ({ ...s, fontSize: Math.min(28, s.fontSize + 1) }))
                    }
                  >
                    А+
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <span className="setting-label">Шрифт</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={`seg-btn ${settings.fontFamily === 'serif' ? 'is-active' : ''}`}
                    onClick={() => setSettings((s) => ({ ...s, fontFamily: 'serif' }))}
                  >
                    С засечками
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${settings.fontFamily === 'sans' ? 'is-active' : ''}`}
                    onClick={() => setSettings((s) => ({ ...s, fontFamily: 'sans' }))}
                  >
                    Без засечек
                  </button>
                </div>
              </div>

              {window.innerWidth >= 1024 && (
                <div className="setting-row">
                  <span className="setting-label">Страницы на экране</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={`seg-btn ${!settings.twoColumn ? 'is-active' : ''}`}
                      onClick={() => setSettings((s) => ({ ...s, twoColumn: false }))}
                    >
                      1
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${settings.twoColumn ? 'is-active' : ''}`}
                      onClick={() => setSettings((s) => ({ ...s, twoColumn: true }))}
                    >
                      2
                    </button>
                  </div>
                </div>
              )}
            </div>
          </LiquidGlass>
        </>
      )}
    </div>
  );
}
