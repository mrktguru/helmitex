import { Component, type ReactNode } from 'react';

// Ошибка при отрисовке любой страницы: без этого React размонтирует всё дерево и остаётся серый экран.
// Показываем текст ошибки, кнопки «Обновить» / «Сбросить вход» и отправляем отчёт на сервер (/api/client-error).
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) { return { error }; }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    const s = document.querySelector('script[type="module"][src*="/assets/"]');
    fetch('/api/client-error', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({
        kind: 'render', message: error?.message ?? String(error),
        stack: `${error?.stack ?? ''}\n--- components:${info.componentStack ?? ''}`,
        url: location.href, bundle: s?.getAttribute('src') ?? '', w: window.innerWidth,
      }),
    }).catch(() => undefined);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="min-h-screen flex items-start justify-center p-4">
        <div className="mt-[12vh] w-full max-w-xl bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
          <div className="text-lg font-semibold mb-2">Страница не открылась из-за ошибки</div>
          <div className="text-slate-600 mb-3">
            Обновите страницу. Если не помогло — нажмите «Сбросить вход» и войдите заново. Ошибка уже отправлена разработчику.
          </div>
          <pre className="whitespace-pre-wrap break-words text-xs bg-slate-50 text-red-700 p-2 rounded-md max-h-48 overflow-auto mb-4">
            {error.message || String(error)}
          </pre>
          <div className="flex gap-2">
            <button onClick={() => location.reload()} className="px-4 py-2 rounded-lg bg-blue-600 text-white">Обновить</button>
            <button
              onClick={() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* приватный режим */ } location.href = '/login'; }}
              className="px-4 py-2 rounded-lg border border-slate-300 bg-white"
            >Сбросить вход</button>
          </div>
        </div>
      </div>
    );
  }
}
