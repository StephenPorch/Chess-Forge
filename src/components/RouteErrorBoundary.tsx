import React from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface RouteErrorBoundaryProps {
  resetKey: string;
  onGoHome: () => void;
  children: React.ReactNode;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  message: string;
}

function detectChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    msg
  );
}

export class RouteErrorBoundary extends React.Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, isChunkError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    const isChunkError = detectChunkLoadError(error);
    const message = error instanceof Error ? error.message : 'Неожиданная ошибка раздела.';
    return { hasError: true, isChunkError, message };
  }

  componentDidCatch(error: unknown): void {
    console.error('ChessForge route error:', error);
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isChunkError: false, message: '' });
    }
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="mx-auto flex w-full max-w-lg flex-1 items-center justify-center p-6">
        <div
          role="alert"
          className="cf-card flex w-full flex-col items-center gap-4 p-6 text-center shadow-xl"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold">
              {this.state.isChunkError
                ? 'Раздел недоступен без сети'
                : 'Ошибка при открытии раздела'}
            </h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {this.state.isChunkError
                ? 'Не удалось загрузить модуль этого раздела. Проверьте подключение к интернету или предварительно прогрейте оффлайн-кэш в Настройках.'
                : this.state.message}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="cf-btn cf-btn-primary px-3.5 py-2 text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Обновить страницу
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, isChunkError: false, message: '' });
                this.props.onGoHome();
              }}
              className="cf-btn px-3.5 py-2 text-xs"
            >
              <Home className="h-3.5 w-3.5" /> В «Обзор»
            </button>
          </div>
        </div>
      </div>
    );
  }
}
