// Экраны: 1) вход → 2) «Подключение Ozon» (пока ключей нет) → 3) аналитика
import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AnalyticsApp, createAnalyticsApi } from './module';
import { request, setUnauthorizedHandler } from './request';
import Connect from './Connect';
import './index.css';

const api = createAnalyticsApi(request, '/analytics');
type Me = { login: string; shop: string; version?: string; ozon: boolean };

function Login({ onDone }: { onDone: () => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await request('/auth/login', { method: 'POST', body: JSON.stringify({ login, password }) }); onDone(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <main className="min-h-screen grid place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 space-y-4 shadow-sm">
        <h1 className="text-xl font-bold tracking-tight">Аналитика Ozon</h1>
        <label className="block text-sm text-slate-600">Логин
          <input autoComplete="username" autoCapitalize="none" required value={login} onChange={(e) => setLogin(e.target.value)} className="mt-1 w-full border border-slate-300 rounded-lg h-10 px-3 bg-white text-slate-900" />
        </label>
        <label className="block text-sm text-slate-600">Пароль
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full border border-slate-300 rounded-lg h-10 px-3 bg-white text-slate-900" />
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button disabled={busy} className="w-full h-10 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white font-medium">{busy ? 'Вхожу…' : 'Войти'}</button>
      </form>
    </main>
  );
}

function Shell() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const nav = useNavigate();
  const load = () => request<Me>('/me').then(setMe).catch(() => setMe(null));
  useEffect(() => { setUnauthorizedHandler(() => setMe(null)); load(); }, []);

  if (me === undefined) return null;
  if (!me) return <Login onDone={load} />;
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-[1500px] mx-auto px-4 h-12 flex items-center justify-between gap-4 text-sm">
          <button onClick={() => nav('/')} className="font-semibold truncate hover:text-brand-700">{me.shop}</button>
          <span className="flex items-center gap-4 text-slate-500">
            <button className="hover:text-slate-900" onClick={() => nav('/connect')}>Подключение Ozon</button>
            <span className="hidden sm:inline">{me.login}</span>
            {me.version && <span className="hidden md:inline text-xs text-slate-400 font-mono" title="Версия приложения">{me.version}</span>}
            <button className="hover:text-slate-900" onClick={async () => { await request('/auth/logout', { method: 'POST' }).catch(() => {}); setMe(null); }}>Выйти</button>
          </span>
        </div>
      </header>
      <main className="max-w-[1500px] mx-auto px-4 py-5">
        <Routes>
          <Route path="/connect" element={<Connect onDone={() => { load(); nav('/'); }} onCancel={() => nav('/')} />} />
          <Route path="*" element={me.ozon ? <AnalyticsApp api={api} /> : <Navigate to="/connect" replace />} />
        </Routes>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><Shell /></BrowserRouter></StrictMode>);
