// Калькулятор на 1 шт: задаются два из трёх — цена продажи, ДРР, маржа; третье считается.
// Никаких средних по продажам: реклама = ДРР × цена этой штуки, затраты Ozon на 1 шт — по начислениям за 28 дней.
import { useState } from 'react';
import clsx from 'clsx';
import { maxAds, minPrice, unitAt, type MarginCfg, type TaxPeriod, type UnitModel } from './econ';
import { Panel, Seg, btnS, neg, parse, pc, rub } from './ui';

const fieldIn = 'w-full h-9 text-right border border-slate-300 rounded-md px-2.5 font-mono text-sm tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-brand-500';

type Solve = 'margin' | 'drr' | 'price';

export default function UnitCalc({ um, t, mc, price0, drr0, target0, onPrice }: {
  um: UnitModel; t: TaxPeriod; mc: MarginCfg; price0: number; drr0: number; target0: number; onPrice: (p: number) => void;
}) {
  const [solve, setSolve] = useState<Solve>('margin');
  const [price, setPrice] = useState(String(Math.round(price0)));
  const [drr, setDrr] = useState(String(Math.round(drr0 * 1000) / 10));
  const [margin, setMargin] = useState(String(target0));

  const P = parse(price), D = parse(drr), M = parse(margin);
  // решаем то, что выбрано
  let p: number | null = P, a: number | null = D != null ? D / 100 : null, note = '';
  if (solve === 'price') {
    p = a != null && M != null ? minPrice(um, a, M, t, mc) : null;
    if (p == null && a != null && M != null) note = 'Маржа недостижима при таком ДРР ни при какой цене до 1 млн ₽';
  } else if (solve === 'drr') {
    a = P != null && M != null ? maxAds(um, P, M, t, mc) : null;
    if (a == null && P != null && M != null) note = 'Маржа недостижима даже без рекламы — поднимайте цену';
  }
  const u = p != null && a != null ? unitAt(um, p, a, t, mc) : null;
  const marginBase = mc.mode === 'price' ? 'от цены продажи' : mc.mode === 'payout' ? 'от выплаты Ozon' : 'от себестоимости';

  const field = (k: Solve, label: string, val: string, set: (v: string) => void, suffix: string, result: string) => (
    <label className="block">
      <span className="text-[11px] text-slate-500">{label}</span>
      {solve === k
        ? <div className="h-9 mt-0.5 flex items-center justify-end px-2.5 rounded-md bg-brand-50 border border-brand-200 font-mono font-semibold text-brand-800">{result}</div>
        : <div className="flex items-center gap-1 mt-0.5"><input className={fieldIn} value={val} inputMode="decimal" onChange={(e) => set(e.target.value)} aria-label={label} /><span className="text-sm text-slate-500 w-5">{suffix}</span></div>}
    </label>
  );

  const rows: [string, number | null, boolean?, string?][] = u ? [
    ['Цена продажи', u.price, true],
    ['Оплата покупателя · база налога', u.price * (um.buyerRate ?? 1), false, `${pc(um.buyerRate ?? 1, 0)} от цены, по начислениям`],
    [`Комиссия Ozon ${pc(um.commRate, 1)}`, -u.comm], ['Логистика', -u.logi], [`Эквайринг ${pc(um.acqRate, 1)}`, -u.acq], ['Хранение и сборы', -(u.fees + u.ret)], ...(u.xdock ? [['Кросс-докинг (оценка)', -u.xdock] as [string, number]] : []),
    ['= К выплате от Ozon', u.payout, true],
    [`Реклама · ДРР ${pc(a, 1)} от цены`, -u.ads], [`Невыкупы · выкуп ${pc(1 / (1 + (um.nbK ?? 0)), 0)}`, -u.nb], [`Налог ${t.rate}%`, -u.tax], ['Себестоимость', -u.cost],
    ['= Прибыль с 1 шт', u.profit, true],
  ] : [];

  return (
    <Panel title="Калькулятор на 1 шт" right={<span className="text-xs text-slate-500">одна штука при заданных условиях — без средних по продажам</span>}>
      <div className="grid lg:grid-cols-[300px_minmax(0,1fr)] gap-6 items-start">
        <div className="space-y-3">
          <div><div className="text-[11px] text-slate-500 mb-1">Считать</div>
            <Seg value={solve} options={[['margin', 'маржу'], ['drr', 'макс. ДРР'], ['price', 'цену']]} onChange={setSolve} label="Что считать" /></div>
          {field('price', 'Цена продажи', price, setPrice, '₽', rub(p))}
          {field('drr', 'ДРР, % от цены', drr, setDrr, '%', a != null ? pc(a, 1) : '—')}
          {field('margin', `Маржа, % ${marginBase}`, margin, setMargin, '%', u ? pc(u.margin, 1) : '—')}
          {note && <p className="text-sm text-red-700">{note}</p>}
          {solve === 'price' && p != null && <button className={btnS} onClick={() => onPrice(p!)}>Подставить в «Цена и параметры»</button>}
          <p className="text-[11px] text-slate-500 leading-4">Комиссия, логистика, эквайринг, сборы и доля оплаты покупателя — по начислениям этого артикула за 28 дней. Реклама = ДРР × цена. Невыкупы = реклама за невыкупленные заказы (на 1 проданную приходится (1 − выкуп) ÷ выкуп невыкупленных) + их логистика туда-обратно; выкуп — по исходам заказов за 90 дней. ДРР — как в кабинете Ozon, от цены заказа.</p>
        </div>
        <table className="w-full text-sm">
          <tbody>
            {rows.map(([l, v, b, h]) => (
              <tr key={l} className={clsx('border-t border-slate-100 first:border-t-0', b && 'font-semibold')}>
                <td className="py-1.5 pr-4">{l}{h && <span className="block text-[11px] text-slate-400 font-normal">{h}</span>}</td>
                <td className={clsx('py-1.5 text-right font-mono tabular-nums whitespace-nowrap', neg(v))}>{rub(v, v != null && Math.abs(v) < 20 ? 1 : 0)}</td>
                <td className="py-1.5 pl-3 text-right font-mono text-[11.5px] text-slate-400 w-16">{v != null && u?.price ? pc(Math.abs(v) / u.price, 1) : ''}</td>
              </tr>))}
            {u && <tr className="border-t-2 border-slate-200 font-semibold"><td className="py-2">Маржа {marginBase}</td><td className={clsx('py-2 text-right font-mono', u.margin != null && u.margin < 0 && 'text-red-700')}>{pc(u.margin, 1)}</td><td className="py-2 pl-3 text-right font-mono text-[11.5px] text-slate-400">{mc.afterTax ? 'после налога' : 'до налога'}</td></tr>}
            {!u && <tr><td className="py-6 text-slate-500">Заполните два поля из трёх</td></tr>}
          </tbody>
        </table>
      </div>
      {u && <p className="text-xs text-slate-500 mt-3">Итого: при цене <b>{rub(u.price)}</b> и ДРР <b>{pc(a, 1)}</b> с каждой проданной штуки остаётся <b className={neg(u.profit)}>{rub(u.profit)}</b> — маржа <b>{pc(u.margin, 1)}</b> {marginBase}. Реклама берётся с каждой штуки, без поправки на органические продажи, и делится на выкуп.</p>}
    </Panel>
  );
}
