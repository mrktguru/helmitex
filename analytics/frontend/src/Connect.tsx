// Экран «Подключение Ozon»: ключи Seller API и Performance API. Сервер проверяет их в Ozon и хранит зашифрованными.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { request } from './request';

export interface Conn {
  seller: { configured: boolean; clientId: string; apiKey: string };
  perf: { configured: boolean; clientId: string; clientSecret: string };
  companyName: string | null; savedAt: string | null; savedBy: string | null;
}

const input = 'mt-1 w-full border border-slate-300 rounded-lg h-10 px-3 bg-white text-slate-900 font-mono text-sm placeholder:font-ui placeholder:text-slate-400';

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="block text-sm text-slate-700">{label}{children}{hint && <span className="block mt-1 text-xs text-slate-500">{hint}</span>}</label>;
}

export default function Connect({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [conn, setConn] = useState<Conn | null>(null);
  const [clientId, setClientId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [perfId, setPerfId] = useState('');
  const [perfSecret, setPerfSecret] = useState('');
  const [perfRemove, setPerfRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { request<Conn>('/ozon/connection').then((c) => { setConn(c); setClientId(c.seller.clientId); }).catch((e) => setError(e.message)); }, []);

  const saved = !!conn?.seller.configured;
  const shopChange = saved && clientId.trim() !== '' && clientId.trim() !== conn!.seller.clientId;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (shopChange && !confirm('Это другой кабинет Ozon. Данные прежнего магазина (загрузка из Ozon, себестоимость, планы) будут удалены. Продолжить?')) return;
    setBusy(true); setError(null);
    try {
      await request<Conn>('/ozon/connection', { method: 'PUT', body: JSON.stringify({ clientId: clientId.trim(), apiKey: apiKey.trim() || undefined, perfClientId: perfId.trim() || undefined, perfClientSecret: perfSecret.trim() || undefined, perfRemove }) });
      onDone();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  if (!conn && !error) return null;
  return (
    <div className="max-w-xl mx-auto">
      <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Подключение Ozon</h1>
      <p className="text-sm text-slate-500 mt-1">
        Ключи проверяются запросом в Ozon и хранятся на сервере в зашифрованном виде. В браузер они больше не возвращаются, видны только последние 4 символа.
      </p>
      {saved && <p className="text-sm text-emerald-700 mt-3">✓ Подключено{conn!.companyName ? `: ${conn!.companyName}` : ''}{conn!.savedAt ? ` · ${new Date(conn!.savedAt).toLocaleString('ru-RU')}` : ''}{conn!.savedBy ? ` · ${conn!.savedBy}` : ''}</p>}

      <form onSubmit={submit} className="mt-5 space-y-6">
        <fieldset className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <legend className="px-1 text-sm font-semibold">Seller API <span className="font-normal text-slate-500">— обязательно</span></legend>
          <p className="text-xs text-slate-500 -mt-1">Кабинет продавца Ozon → Настройки → Seller API → «Сгенерировать ключ». Чтобы менять цены и акции из карточки артикула, ключу нужны права на цены и акции.</p>
          <Field label="Client-Id"><input className={input} inputMode="numeric" required value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="например, 1234567" autoComplete="off" /></Field>
          <Field label="Api-Key" hint={saved && !shopChange ? 'Оставьте пустым, чтобы не менять сохранённый.' : undefined}>
            <input className={input} type="password" required={!saved || shopChange} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={saved && !shopChange ? `сохранён ${conn!.seller.apiKey}` : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'} autoComplete="new-password" />
          </Field>
          {shopChange && <p className="text-sm text-amber-700">Другой Client-Id: это другой магазин. После сохранения данные прежнего удалятся и загрузятся заново.</p>}
        </fieldset>

        <fieldset className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <legend className="px-1 text-sm font-semibold">Performance API <span className="font-normal text-slate-500">— реклама, желательно</span></legend>
          <p className="text-xs text-slate-500 -mt-1">performance.ozon.ru → Настройки → API → «Создать». Без этих ключей не будет рекламы за клики и «оплаты за заказ» по товарам.</p>
          {conn?.perf.configured && <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={perfRemove} onChange={(e) => setPerfRemove(e.target.checked)} /> Отключить Performance API</label>}
          {!perfRemove && <>
            <Field label="client_id"><input className={input} value={perfId} onChange={(e) => setPerfId(e.target.value)} placeholder={conn?.perf.configured && !shopChange ? `сохранён ${conn.perf.clientId}` : '12345678-1700000000000@advertising.performance.ozon.ru'} autoComplete="off" /></Field>
            <Field label="client_secret" hint={conn?.perf.configured && !shopChange ? 'Оставьте поля пустыми, чтобы не менять сохранённые.' : undefined}>
              <input className={input} type="password" value={perfSecret} onChange={(e) => setPerfSecret(e.target.value)} placeholder={conn?.perf.configured && !shopChange ? `сохранён ${conn.perf.clientSecret}` : ''} autoComplete="new-password" />
            </Field>
          </>}
        </fieldset>

        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center gap-3">
          <button disabled={busy} className="h-10 px-5 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white font-medium">{busy ? 'Проверяю ключи в Ozon…' : saved ? 'Сохранить' : 'Подключить'}</button>
          {saved && onCancel && <button type="button" onClick={onCancel} className="h-10 px-4 rounded-lg text-slate-600 hover:text-slate-900">К аналитике</button>}
        </div>
        {!saved && <p className="text-xs text-slate-500">После подключения данные за последние 120 дней загружаются в фоне: обычно от нескольких минут до получаса.</p>}
      </form>
    </div>
  );
}
