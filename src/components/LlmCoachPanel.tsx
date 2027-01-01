import React, { useEffect, useRef, useState } from 'react';
import { Bot, KeyRound, Loader2, Send } from 'lucide-react';
import {
  askLlmCoach,
  isLlmConfigured,
  loadLlmConfig,
} from '../engine/llmCoach';

interface LlmCoachPanelProps {
  title: string;
  quickPrompts: string[];
  buildPrompt: (question: string) => { system: string; user: string };
  onOpenSettings: () => void;
}

export const LlmCoachPanel: React.FC<LlmCoachPanelProps> = ({
  title,
  quickPrompts,
  buildPrompt,
  onOpenSettings,
}) => {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const cfg = loadLlmConfig();
  const ready = isLlmConfigured(cfg);

  const runQuery = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setBusy(true);
    try {
      const prompt = buildPrompt(trimmed);
      const reply = await askLlmCoach(loadLlmConfig(), prompt, controller.signal);
      if (!controller.signal.aborted) {
        setAnswer(reply);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Ошибка запроса к LLM.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  if (!ready) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--bg-elevated)] p-3 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-[var(--text-secondary)]">
          <Bot className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <span>BYOK ИИ-тренер (Gemini / OpenAI) не подключён — работает 100% офлайн-комментатор.</span>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="cf-btn cf-btn-compact ml-auto shrink-0 whitespace-nowrap text-xs"
        >
          <KeyRound className="h-3.5 w-3.5" /> Подключить ключ
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5 rounded-xl bg-[var(--bg-elevated)] p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-[var(--accent-primary)]">
          <Bot className="h-3.5 w-3.5" /> {title}
        </span>
        <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
          {cfg.provider} / {cfg.model}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {quickPrompts.map((qp) => (
          <button
            key={qp}
            type="button"
            disabled={busy}
            onClick={() => {
              setQuestion(qp);
              runQuery(qp);
            }}
            className="cf-btn cf-btn-compact text-[11px]"
          >
            {qp}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          runQuery(question);
        }}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Спросите про ход, план или слабость соперника..."
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)] lg:min-h-[36px]"
        />
        <button
          type="submit"
          disabled={busy || !question.trim()}
          className="cf-btn cf-btn-primary shrink-0 px-3"
          aria-label="Отправить вопрос"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
        </button>
      </form>

      {error && (
        <div className="rounded-xl bg-[var(--accent-crimson-soft)] p-2.5 text-[11px] text-[var(--accent-crimson)]">
          {error}
        </div>
      )}

      {answer && (
        <div className="cf-scroll max-h-48 whitespace-pre-wrap rounded-xl bg-[var(--bg-surface)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)]">
          {answer}
        </div>
      )}
    </div>
  );
};
