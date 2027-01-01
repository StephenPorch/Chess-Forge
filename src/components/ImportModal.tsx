import React, { useEffect, useRef, useState } from 'react';
import { Upload, FileText, Globe, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { GameRecord } from '../types/chess';
import { parseMultiPgn } from '../chess/pgnParser';
import { detectGameEco } from '../chess/eco';
import { importExternalGames } from '../storage/externalImport';
import { ModalDialog } from './ModalDialog';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (games: GameRecord[]) => void;
}

type Tab = 'file' | 'text' | 'online';

export const ImportModal: React.FC<ImportModalProps> = ({ open, onClose, onImported }) => {
  const [tab, setTab] = useState<Tab>('text');
  const [rawText, setRawText] = useState('');
  const [platform, setPlatform] = useState<'lichess' | 'chesscom'>('lichess');
  const [username, setUsername] = useState('');
  const [maxGames, setMaxGames] = useState(20);
  const [perfType, setPerfType] = useState('blitz,rapid,classical');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const MAX_PGN_FILE_BYTES = 25 * 1024 * 1024;

  // Abort any in-flight online import and pending close timer when closing or unmounting
  useEffect(() => {
    if (!open) {
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const enrichAndFinish = async (games: GameRecord[]) => {
    const enriched: GameRecord[] = [];
    for (const g of games) {
      const eco = await detectGameEco(g.nodes, g.mainlineIds);
      enriched.push({ ...g, eco });
    }
    if (!openRef.current) return;
    setStatus(`Импортировано партий: ${enriched.length}`);
    onImported(enriched);
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setStatus(null);
      setRawText('');
      onClose();
    }, 550);
  };

  const handleParseText = async () => {
    setError(null);
    setStatus(null);
    if (!rawText.trim()) {
      setError('Вставьте PGN партии, список ходов или строку FEN.');
      return;
    }
    setLoading(true);
    try {
      const parsed = parseMultiPgn(rawText, 'pgn');
      if (parsed.length === 0) {
        setError('Не удалось распознать ни одной корректной партии или FEN.');
        return;
      }
      await enrichAndFinish(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка разбора PGN.');
    } finally {
      setLoading(false);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setStatus(null);
    setLoading(true);
    try {
      const allGames: GameRecord[] = [];
      for (const file of Array.from(files)) {
        if (file.size > MAX_PGN_FILE_BYTES) {
          throw new Error(`Файл «${file.name}» превышает лимит 25 МБ.`);
        }
        const text = await file.text();
        const parsed = parseMultiPgn(text, 'pgn');
        allGames.push(...parsed);
      }
      if (allGames.length === 0) {
        setError('В выбранных файлах не найдено корректных шахматных партий.');
        return;
      }
      await enrichAndFinish(allGames);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось прочитать файл.');
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleExternalFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    setLoading(true);
    try {
      const games = await importExternalGames({
        platform,
        username,
        maxGames,
        perfType,
        signal: controller.signal,
        onProgress: (msg) => {
          if (!controller.signal.aborted) setStatus(msg);
        },
      });
      if (controller.signal.aborted) return;
      await enrichAndFinish(games);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Ошибка загрузки партий.');
    } finally {
      if (fetchAbortRef.current === controller) {
        fetchAbortRef.current = null;
      }
      setLoading(false);
    }
  };

  return (
    <ModalDialog open={open} title="Импорт партий (PGN / FEN / Lichess / Chess.com)" onClose={onClose}>
      {/* Tabs */}
      <div className="mb-4 grid grid-cols-1 gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => { setTab('text'); setError(null); }}
          className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold transition lg:min-h-[36px] ${
            tab === 'text' ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm' : 'text-[var(--text-muted)]'
          }`}
        >
          <FileText className="h-3.5 w-3.5 shrink-0" />
          Текст PGN / FEN
        </button>
        <button
          type="button"
          onClick={() => { setTab('file'); setError(null); }}
          className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold transition lg:min-h-[36px] ${
            tab === 'file' ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm' : 'text-[var(--text-muted)]'
          }`}
        >
          <Upload className="h-3.5 w-3.5 shrink-0" />
          Файлы .pgn
        </button>
        <button
          type="button"
          onClick={() => { setTab('online'); setError(null); }}
          className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold transition lg:min-h-[36px] ${
            tab === 'online' ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm' : 'text-[var(--text-muted)]'
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" />
          Lichess / Chess.com
        </button>
      </div>

      {tab === 'text' && (
        <div className="space-y-3">
          <p className="text-xs text-[var(--text-secondary)]">
            Поддерживаются одиночные и мульти-PGN, подварианты <code>(...)</code>, комментарии <code>{'{...}'}</code>, стрелки <code>[%cal]</code>, русская/английская нотация и чистый FEN.
          </p>
          <textarea
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            rows={9}
            placeholder={'[White "Игрок 1"]\n[Black "Игрок 2"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 ...'}
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent-primary)]"
          />
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={onClose} className="cf-btn">
              Отмена
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleParseText}
              className="cf-btn cf-btn-primary"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              Загрузить в библиотеку
            </button>
          </div>
        </div>
      )}

      {tab === 'file' && (
        <div className="space-y-3">
          <button
            type="button"
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-12 text-center transition ${
              dragging
                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-primary)] hover:border-[var(--accent-primary)]'
            }`}
          >
            <Upload className="h-8 w-8 text-[var(--accent-primary)]" />
            <div className="text-sm font-medium">Перетащите .pgn файлы сюда или нажмите для выбора</div>
            <div className="text-xs text-[var(--text-muted)]">
              Можно загружать архивы с десятками и сотнями партий одного соперника
            </div>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pgn,.txt"
            multiple
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />
        </div>
      )}

      {tab === 'online' && (
        <form onSubmit={handleExternalFetch} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setPlatform('lichess')}
              className={`cf-btn py-2.5 ${platform === 'lichess' ? 'cf-chip-active' : ''}`}
            >
              Lichess.org
            </button>
            <button
              type="button"
              onClick={() => setPlatform('chesscom')}
              className={`cf-btn py-2.5 ${platform === 'chesscom' ? 'cf-chip-active' : ''}`}
            >
              Chess.com
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Ник или ссылка на профиль
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={
                platform === 'lichess'
                  ? 'Например: DrNykterstein или lichess.org/@/...'
                  : 'Например: Hikaru или chess.com/member/...'
              }
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-primary)] lg:min-h-[38px]"
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Количество партий
              </label>
              <select
                value={maxGames}
                onChange={(e) => setMaxGames(Number(e.target.value))}
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm lg:min-h-[38px]"
              >
                <option value={10}>Последние 10</option>
                <option value={20}>Последние 20</option>
                <option value={40}>Последние 40</option>
                <option value={75}>Последние 75</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Контроль времени
              </label>
              <select
                value={perfType}
                onChange={(e) => setPerfType(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm lg:min-h-[38px]"
              >
                <option value="blitz,rapid,classical">Блиц + Рапид + Классика</option>
                <option value="rapid,classical">Только Рапид и Классика</option>
                <option value="blitz">Только Блиц</option>
                <option value="bullet">Только Пуля</option>
                <option value="all">Все контроли</option>
              </select>
            </div>
          </div>

          <p className="text-[11px] text-[var(--text-muted)]">
            Используется открытое публичное API (ключи и авторизация не требуются).
          </p>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="cf-btn">
              Отмена
            </button>
            <button type="submit" disabled={loading} className="cf-btn cf-btn-primary">
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              Загрузить партии
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] p-3 text-xs text-[var(--accent-crimson)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {status && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] p-3 text-xs text-[var(--accent-emerald)]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{status}</span>
        </div>
      )}
    </ModalDialog>
  );
};
