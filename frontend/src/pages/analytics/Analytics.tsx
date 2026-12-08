// Страница портала: модуль «Аналитика» с запросами портала (авторизация, обновление токена).
// Без бокового меню портала — широкие таблицы занимают весь экран; переход в портал — в шапке.
import { Link, useNavigate } from 'react-router-dom';
import { AnalyticsApp, createAnalyticsApi } from '../../modules/analytics';
import { api as portalApi, request } from '../../api/client';
import { useAuthStore } from '../../store/useAuthStore';
import { LAST_PORTAL_PATH } from '../stock/StockLayout';

const api = createAnalyticsApi(request, '/analytics');

export default function Analytics() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  // возвращаемся туда, откуда пришли в аналитику (страница портала из sessionStorage)
  const portalPath = sessionStorage.getItem(LAST_PORTAL_PATH) || '/stock';

  async function logout() {
    await portalApi.logout().catch(() => {});
    clearAuth();
    navigate('/login');
  }

  const seg = 'px-3 h-8 inline-flex items-center rounded-md whitespace-nowrap';
  return (
    <div className="min-h-screen bg-[#EEF2F3] text-slate-900 font-ui print:bg-white">
      <header className="bg-white border-b border-slate-200 print:hidden">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-6 h-14 flex items-center gap-3 sm:gap-5 text-sm">
          <Link to="/stock" className="font-bold tracking-tight text-base">HELMITEX</Link>
          <nav aria-label="Раздел" className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100">
            <Link to={portalPath} className={`${seg} text-slate-600 hover:text-slate-900 hover:bg-white/70`}>
              <span className="sm:hidden">← Портал</span><span className="hidden sm:inline">← Учёт производства</span>
            </Link>
            <span aria-current="page" className={`${seg} bg-white text-slate-900 font-semibold shadow-sm`}>Аналитика</span>
          </nav>
          <div className="ml-auto flex items-center gap-4 text-slate-500">
            <Link to="/projects" className="hidden md:inline hover:text-slate-900">Этикетки и коды ЧЗ</Link>
            <span className="hidden lg:inline text-xs text-slate-400 truncate max-w-[220px]">{user?.email}</span>
            <button onClick={logout} className="hover:text-slate-900">Выйти</button>
          </div>
        </div>
      </header>
      <main className="max-w-[1600px] mx-auto px-3 sm:px-6 py-4 lg:py-6 print:p-0 print:max-w-none">
        <AnalyticsApp api={api} />
      </main>
    </div>
  );
}
