import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Scheme } from './api';
import { Seg, fmt, neg, parse, pc, rub, todayMsk, ProductImg } from './ui';

// Значение, которое можно поправить прямо в таблице (пунктир)
function Editable({ value, suffix = '', onSave, label }: { value: number | null; suffix?: string; onSave: (v: number) => Promise<void>; label: string }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  if (!edit) return (
    <button type="button" aria-label={`Изменить: ${label}`} onClick={(e) => { e.stopPropagation(); setV(value != null ? String(value) : ''); setEdit(true); }}
      className="font-mono tabular-nums border-b border-dashed border-brand-300 hover:bg-brand-50 rounded-sm px-0.5">{value != null ? fmt(value, 2) : '—'}{suffix}</button>
  );
  // Enter и потеря фокуса — одно сохранение; не меняли значение — ничего не отправляем
  const save = async () => { if (saving.current) return; const n = parse(v); if (n == null || n === value) { setEdit(false); return; } saving.current = true; setBusy(true); try { await onSave(n); setEdit(false); } catch (e: any) { alert(e.message); } saving.current = false; setBusy(false); };
  return <input autoFocus disabled={busy} value={v} onChange={(e) => setV(e.target.value)} onClick={(e) => e.stopPropagation()} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEdit(false); }} aria-label={label}
    className="w-20 h-7 text-right border border-brand-400 rounded px-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand-300" />;
}
// Прибыль на 1 шт при текущей цене и одном ДРР (факт или план) — реклама на проданную штуку: цена × ДРР ÷ выкуп, как в карточке
function UnitProfit({ r, profit, adm }: { r: any; profit: number | null; adm: 'fact' | 'plan' }) {
  const drr = adm === 'fact' ? r.drr : r.adsPlan; const ads = adm === 'fact' ? r.unit.adsFact : r.unit.adsPlan;
  return (
    <div className="flex flex-col items-end leading-tight min-w-[120px]" title={`Цена ${rub(r.price)} − расходы Ozon − реклама ${rub(ads)} (цена × ДРР ${pc(drr, 1)}) − невыкупы ${rub(adm === 'fact' ? r.unit.nbFact : r.unit.nbPlan)} (выкуп ${pc(r.buyout, 0)}) − подписки − налог − себестоимость`}>
      <span className={clsx('font-mono tabular-nums font-semibold text-[14px]', neg(profit))}>{rub(profit)}</span>
      <small className="font-mono text-[11px] text-slate-400">при ДРР {pc(drr, 1)}</small>
    </div>
  );
}
// главная причина отмен (без «прочих»)
const NBG: Record<string, string> = { delivery: 'срок', price: 'цена', handover: 'отказ' };
const topNb = (nb: any) => { if (!nb?.cancelled) return ''; const [g, q] = Object.entries(nb.groups as Record<string, number>).filter(([k]) => k !== 'other').sort((a, b) => b[1] - a[1])[0] ?? []; return q ? ` · ${NBG[g!]} ${Math.round((q as number) / nb.cancelled * 100)}%` : ''; };
const Two = ({ a, b, cls }: { a: React.ReactNode; b?: React.ReactNode; cls?: string }) => (
  <div className="flex flex-col items-end leading-tight"><span className={clsx('font-mono tabular-nums', cls)}>{a}</span>{b != null && <small className="font-mono text-[11px] text-slate-400">{b}</small>}</div>
);

export default function SkuTable({ api, scheme, onOpen }: { api: AnalyticsApi; scheme: Scheme; onOpen: (sku: string) => void }) {
  const [win, setWin] = useState<'7' | '14' | '30'>('7');
  const [adm, setAdm] = useState<'fact' | 'plan'>('fact');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ver, setVer] = useState(0);
  useEffect(() => { let live = true; setErr(''); api.skus({ window: +win, scheme }).then((d) => live && setData(d)).catch((e) => live && setErr(e.message)); return () => { live = false; }; }, [win, scheme, ver]);
  const reload = () => setVer((v) => v + 1);

  const th = 'bg-slate-50 font-medium text-slate-500 text-[11.5px] px-2.5 py-1.5 text-right whitespace-nowrap border-b border-slate-200 sticky top-[29px] z-10';
  const grp = 'bg-slate-50 text-[11px] uppercase tracking-wider text-brand-700 font-semibold px-2.5 py-1.5 text-center border-b border-slate-200 border-l sticky top-0 z-10';
  const td = 'px-2.5 py-2 text-right whitespace-nowrap border-b border-slate-100 align-middle';
  const rows: any[] = data?.rows ?? [];
  // средневзвешенно по штукам
  const w = rows.reduce((a, r) => a + (r.perDay * r.buyout || 0), 0);
  const avg = (f: (r: any) => number | null | undefined) => (w ? rows.reduce((a, r) => a + (f(r) ?? 0) * (r.perDay * r.buyout || 0), 0) / w : null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm text-slate-600">Затраты Ozon и факт ДРР за</span><Seg value={win} options={[['7', '7 дней'], ['14', '14 дней'], ['30', '30 дней']]} onChange={setWin} label="Окно" />
        <span className="text-sm text-slate-600 ml-2">Прибыль на 1 шт при ДРР</span><Seg value={adm} options={[['fact', 'факт'], ['plan', 'план']]} onChange={setAdm} label="Реклама" />
        <span className="text-xs text-slate-500 ml-auto">Пунктиром — меняется прямо в таблице · клик по товару — карточка</span>
      </div>
      {err && <p className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl px-4 py-3">{err}</p>}
      {!data ? <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">Считаю…</div> : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-auto max-h-[75vh]">
          <table className="min-w-full border-separate border-spacing-0 text-[13px]">
            <thead>
              <tr>
                <th className={clsx(grp, 'left-0 z-30 border-l-0')} />
                <th colSpan={3} className={grp}>Цены</th><th colSpan={6} className={grp}>Ozon на 1 шт</th><th colSpan={2} className={grp}>Реклама на 1 шт</th>
                <th colSpan={2} className={grp}>Налог и расходы</th><th colSpan={6} className={grp}>Итог на 1 шт</th><th colSpan={3} className={grp}>Объём</th>
              </tr>
              <tr>
                <th className={clsx(th.replace('text-right', 'text-left'), 'left-0 z-30')}>Товар</th>
                <th className={clsx(th, 'border-l')}>Себестоимость</th><th className={th}>Цена продажи</th><th className={th}>На сайте<br />скидка Ozon</th>
                <th className={clsx(th, 'border-l')}>Комиссия</th><th className={th}>Логистика</th><th className={th}>Эквайринг</th><th className={th}>Хранение<br />и сборы</th><th className={th}>Невыкупы</th><th className={th}>Кросс-<br />докинг</th>
                <th className={clsx(th, 'border-l')}>План ДРР</th><th className={th}>Факт ДРР<br />{win} дн.</th>
                <th className={clsx(th, 'border-l')}>Налог</th><th className={th}>Всего<br />расходов</th>
                <th className={clsx(th, 'border-l')}>К выплате</th><th className={th}>Прибыль<br />на 1 шт</th><th className={th}>Маржа</th><th className={th}>ROI</th><th className={th}>Мин. цена<br />для цели</th><th className={th}>Макс. ДРР<br />для цели</th>
                <th className={clsx(th, 'border-l')}>Выкуп</th><th className={th}>Заказов<br />в день</th><th className={th}>Прибыль<br />в день</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => { const u = r.unit; const profit = u ? (adm === 'fact' ? u.profitFact : u.profitPlan) : null; const margin = u ? (adm === 'fact' ? u.marginFact : u.marginPlan) : null;
                return (
                  <tr key={r.sku} className="group cursor-pointer hover:bg-slate-50/70" onClick={() => onOpen(r.sku)}>
                    <td className={clsx(td, 'text-left sticky left-0 z-[5] bg-white group-hover:bg-slate-50')}>
                      <div className="flex items-center gap-3 min-w-[230px]"><ProductImg src={r.image} /><div className="min-w-0"><div className="font-medium leading-tight truncate max-w-[200px] group-hover:text-brand-700" title={r.name}>{r.name}</div><div className="text-xs text-slate-400 font-mono">{r.sku}</div></div></div>
                    </td>
                    <td className={clsx(td, 'border-l border-l-slate-200')}><Two a={<Editable value={r.cost} suffix=" ₽" label={`себестоимость ${r.name}`} onSave={async (v) => { await api.setCost(r.sku, { from: todayMsk(), cost: v }); reload(); }} />} b={r.costSource === 'ozon' ? <span title="ручной себестоимости нет — взята из Ozon (net_price)">из Ozon</span> : r.costSource == null ? <span className="text-red-600">нет</span> : pc(r.cost / r.price, 0)} /></td>
                    <td className={td}><Two a={<Editable value={r.price} suffix=" ₽" label={`цена ${r.name}`} onSave={async (v) => { await api.update(r.sku, { price: v }); reload(); }} />} b={r.limit && r.price < r.limit ? <span className="text-red-600">ниже огранич. Ozon</span> : 'цена продавца'} /></td>
                    <td className={td}><Two a={rub(r.site)} b={r.site ? `−${pc(1 - r.site / r.price, 0)}` : '—'} /></td>
                    {u ? <>
                      <td className={clsx(td, 'border-l border-l-slate-200')}><Two a={rub(u.comm)} b={pc(u.commRate, 0)} /></td>
                      <td className={td}><Two a={rub(u.logi)} b={pc(u.logi / r.price, 0)} /></td>
                      <td className={td}><Two a={rub(u.acq, 1)} b={pc(u.acq / r.price, 1)} /></td>
                      <td className={td}><Two a={rub(u.fees)} b={pc(u.fees / r.price, 1)} /></td>
                      <td className={td}><Two a={rub(adm === 'fact' ? u.nbFact : u.nbPlan)} b={<span title={r.nb ? `по исходам заказов за 90 дн.: ${r.nb.delivered} доставлено из ${r.nb.delivered + r.nb.cancelled}${r.nb.source === 'shop' ? ' (мало заказов — выкуп магазина)' : ''}` : ''}>выкуп {pc(r.buyout, 0)}{topNb(r.nb)}</span>} /></td>
                      <td className={td}><Two a={r.xd ? (r.xd.liters == null ? <span className="text-amber-700" title="Нет литража — укажите в карточке товара">нет литража</span> : rub(u.xdock, 1)) : '—'} b={r.xd?.liters != null ? `${fmt(r.xd.liters, 1)} л${r.xd.fboShare < 0.995 ? ` · FBO ${pc(r.xd.fboShare, 0)}` : ''}` : undefined} /></td>
                      <td className={clsx(td, 'border-l border-l-slate-200')}><Two a={<Editable value={Math.round(r.adsPlan * 1000) / 10} suffix="%" label={`плановый ДРР ${r.name}`} onSave={async (v) => { await api.plan(r.sku, { adsPlan: v / 100 }); reload(); }} />} b={rub(u.adsPlan)} /></td>
                      <td className={td}><Two a={pc(r.drr, 0)} b={rub(u.adsFact)} cls={r.drr > r.adsPlan ? 'text-red-700' : ''} /></td>
                      <td className={clsx(td, 'border-l border-l-slate-200')}><Two a={rub(u.tax)} b={pc(u.tax / r.price, 1)} /></td>
                      <td className={td}><Two a={rub(u.all)} b={pc(u.all / r.price, 0)} /></td>
                      <td className={clsx(td, 'border-l border-l-slate-200')}><Two a={rub(u.payout)} b={pc(u.payout / r.price, 0)} /></td>
                      <td className={td}><UnitProfit r={r} profit={profit} adm={adm} /></td>
                      <td className={clsx(td, 'font-mono tabular-nums', margin != null && margin * 100 < r.target ? 'text-red-700' : '')}><Two a={pc(margin)} b={`цель ${r.target}%`} /></td>
                      <td className={clsx(td, 'font-mono', neg(u.roi))}>{pc(u.roi, 0)}</td>
                      <td className={td}><Two a={rub(u.minPrice)} b={u.minPrice > r.price ? <span className="text-red-600">выше текущей</span> : `цель ${r.target}%`} cls={u.minPrice > r.price ? 'text-red-700 font-semibold' : ''} /></td>
                      <td className={td}><Two a={u.maxDrr == null ? '—' : pc(u.maxDrr, 0)} b={u.maxDrr == null ? 'цель недостижима' : u.maxDrr < r.drr ? <span className="text-red-600">факт выше</span> : `запас ${pc(u.maxDrr - r.drr, 0)}`} /></td>
                    </> : <td colSpan={14} className={clsx(td, 'text-left text-slate-400 border-l border-l-slate-200')}>Нет цены в Ozon</td>}
                    <td className={clsx(td, 'font-mono border-l border-l-slate-200')}>{pc(r.buyout, 0)}</td><td className={clsx(td, 'font-mono')}>{fmt(r.perDay, r.perDay < 10 ? 1 : 0)}</td><td className={clsx(td, 'font-mono', neg(r.dayProfit))}>{rub(r.dayProfit)}</td>
                  </tr>
                ); })}
              {rows.length > 0 && <tr className="font-semibold bg-slate-50">
                <td className={clsx(td, 'text-left sticky left-0 bg-slate-50')}>Магазин <span className="font-normal text-xs text-slate-500">средневзв. по штукам</span></td>
                <td className={clsx(td, 'font-mono border-l')}>{rub(avg((r) => r.cost))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.price))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.site ?? r.price))}</td>
                <td className={clsx(td, 'font-mono border-l')}>{rub(avg((r) => r.unit?.comm))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.unit?.logi))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.unit?.acq), 1)}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.unit?.fees))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => (adm === 'fact' ? r.unit?.nbFact : r.unit?.nbPlan)))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.unit?.xdock), 1)}</td>
                <td className={clsx(td, 'border-l')}><Two a={pc(avg((r) => r.adsPlan), 0)} b={rub(avg((r) => r.unit?.adsPlan))} /></td><td className={td}><Two a={pc(avg((r) => r.drr), 0)} b={rub(avg((r) => r.unit?.adsFact))} /></td>
                <td className={clsx(td, 'font-mono border-l')}>{rub(avg((r) => r.unit?.tax))}</td><td className={clsx(td, 'font-mono')}>{rub(avg((r) => r.unit?.all))}</td>
                <td className={clsx(td, 'font-mono border-l')}>{rub(avg((r) => r.unit?.payout))}</td><td className={clsx(td, 'font-mono', neg(avg((r) => (adm === 'fact' ? r.unit?.profitFact : r.unit?.profitPlan))))}>{rub(avg((r) => (adm === 'fact' ? r.unit?.profitFact : r.unit?.profitPlan)))}</td><td className={td} /><td className={td} /><td className={td} /><td className={td} />
                <td className={clsx(td, 'border-l')} /><td className={clsx(td, 'font-mono')}>{fmt(rows.reduce((a, r) => a + r.perDay, 0))}</td><td className={clsx(td, 'font-mono')}>{rub(rows.reduce((a, r) => a + (r.dayProfit ?? 0), 0))}</td>
              </tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-slate-500 leading-5 max-w-5xl">
        <b>Цена продажи</b> — ваша цена после акций продавца, от неё считаются комиссия и ДРР. <b>На сайте</b> — сколько в среднем заплатил покупатель (из начислений), разница — скидка Ozon. <b>Налог</b> — с оплаты покупателя: баллы за скидки в базу не входят. Затраты Ozon на 1 шт — по начислениям за окно; с 01.12 комиссия считается вместе с компенсацией скидки Ozon. <b>Мин. цена</b> и <b>Макс. ДРР</b> — для целевой маржи с <b>плановой</b> рекламой. <b>Кросс-докинг</b> — оценка на 1 шт: литраж × средний тариф за 1 л (по кластерам, куда отгружался товар, и зонам приёма из настроек) + приём и доставка грузоместа ÷ штук в нём; для FBS не считается. <b>Подписки, штрафы, размещение и прочие расходы магазина</b> в юнит-экономику не входят — они в Сводке магазина. <b>Факт ДРР</b> — ставка рекламы товара за окно, как в карточке и «Заказах»: расход на клики ÷ выручка всех заказов товара + оплата за заказ. <b>Реклама на 1 шт</b> — цена × ДРР. <b>Невыкупы</b> — на проданную штуку: реклама за невыкупленные заказы + их логистика туда-обратно; выкуп — по исходам заказов товара за 90 дней (доставлено ÷ доставлено и отменено). <b>Прибыль на 1 шт</b> — одна штука по текущей цене: цена − расходы Ozon − реклама − подписки − налог − себестоимость. Без деления на органические и рекламные продажи; посчитать другую цену, ДРР или маржу — в калькуляторе карточки товара. </p>
    </div>
  );
}
