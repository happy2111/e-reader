import type { BookItem, ChapterItem } from '../data/mockBooks';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

function resolveAssetUrl(path: string | null): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path) || path.startsWith('data:')) {
    return path;
  }
  return apiUrl(path.startsWith('/') ? path : `/${path}`);
}

function rewriteChapterAssetUrls(html: string): string {
  if (!API_BASE) return html;
  return html.replace(/(src|href|poster)=(["'])(\/api\/[^"']+)\2/gi, `$1=$2${API_BASE}$3$2`);
}

interface RemoteProgressSummary {
  chapterIndex: number;
  blockIndex: number;
  charOffset: number;
  percentage: number;
  cfi?: string | null;
  updatedAt: string | null;
}

interface RemoteBookSummary {
  id: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  totalChapters: number;
  progress: RemoteProgressSummary | null;
}

interface RemoteChapterResponse {
  bookId: string;
  chapterIndex: number;
  title: string;
  totalChapters: number;
  blockCount: number;
  stylesheets: string[];
  html: string;
}

export interface ProgressPayload {
  chapterIndex: number;
  blockIndex: number;
  charOffset: number;
  percentage: number;
  cfi?: string | null;
  updatedAt: string;
}

export async function fetchRemoteBooks(): Promise<BookItem[] | null> {
  try {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    const res = await fetch(apiUrl('/api/books'), {
      signal: controller.signal,
      cache: 'no-store',
    });
    window.clearTimeout(timeout);
    if (!res.ok) return null;

    const data = (await res.json()) as RemoteBookSummary[];
    return data.map((b) => ({
      id: b.id,
      title: b.title,
      author: b.author || '',
      progress: Math.round((b.progress?.percentage ?? 0) * 100),
      cover: resolveAssetUrl(b.coverUrl),
      chapters: [],
      isRemote: true,
      totalChapters: b.totalChapters,
    }));
  } catch {
    return null;
  }
}

export async function uploadRemoteEpub(file: File): Promise<BookItem> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(apiUrl('/api/books'), { method: 'POST', body: form });
  if (!res.ok) {
    let message = `Ошибка загрузки (${res.status})`;
    try {
      const err = (await res.json()) as { message?: string };
      if (err.message) message = err.message;
    } catch {
      // Ignore parse errors
    }
    throw new Error(message);
  }
  const b = (await res.json()) as RemoteBookSummary;
  return {
    id: b.id,
    title: b.title,
    author: b.author || '',
    progress: 0,
    cover: resolveAssetUrl(b.coverUrl),
    chapters: [],
    isRemote: true,
    totalChapters: b.totalChapters,
  };
}

export async function deleteRemoteBook(bookId: string): Promise<boolean> {
  try {
    const res = await fetch(apiUrl(`/api/books/${encodeURIComponent(bookId)}`), {
      method: 'DELETE',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchRemoteChapters(
  bookId: string,
  totalChapters: number,
): Promise<ChapterItem[] | null> {
  try {
    const requests = Array.from({ length: totalChapters }, (_, idx) =>
      fetch(apiUrl(`/api/books/${encodeURIComponent(bookId)}/chapters/${idx}`), {
        cache: 'no-store',
      }).then((r) => (r.ok ? (r.json() as Promise<RemoteChapterResponse>) : null)),
    );
    const chapters = await Promise.all(requests);
    if (chapters.some((c) => c === null)) return null;
    return chapters.map((c) => ({
      title: c!.title,
      html: rewriteChapterAssetUrls(c!.html),
    }));
  } catch {
    return null;
  }
}

export async function fetchRemoteProgress(bookId: string): Promise<ProgressPayload | null> {
  try {
    const res = await fetch(apiUrl(`/api/books/${encodeURIComponent(bookId)}/progress`), {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as ProgressPayload;
  } catch {
    return null;
  }
}

export async function saveRemoteProgress(bookId: string, payload: ProgressPayload): Promise<boolean> {
  try {
    const res = await fetch(apiUrl(`/api/books/${encodeURIComponent(bookId)}/progress`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}
