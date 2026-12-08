import { ReactNode, useEffect, useRef, useState } from 'react';
import { C, dayLabel, dm, fmt, pc, rub } from './ui';
import { Locked, fakeValue, usePremium } from './premium';

// Панели с общей осью дат (вчера слева) и общей подсказкой дня
export interface Panel {
  t: string; h: number;
  stack?: { v: (r: any) => number | null; c: string | ((v: number) => string) }[];
  lines?: { v: (r: any) => number | null; c: string; dash?: string; w?: number }[];
  right?: { v: (r: any) => number | null; c: string; op?: number; f: (v: number) => string };
  zero?: boolean; f?: (v: number) => string;
  /** данные только с Premium Plus — без подписки панель размыта под плашкой */
  premium?: boolean;
}
function PanelSvg({ p, s }: { p: Panel; s: any[] }) {
  const W = 1000, H = p.h, n = s.length, bw = W / Math.max(1, n), pad = 4;
  const stackTot = s.map((r) => (p.stack ?? []).reduce((a, b) => a + (b.v(r) ?? 0), 0));
  const lineVals = (p.lines ?? []).flatMap((l) => s.map(l.v)).filter((v): v is number => v != null && Number.isFinite(v));
  const all = [...stackTot, ...lineVals];
  const lmax = Math.max(1, ...all) * 1.08;
  const lmin = p.zero === false && lineVals.length ? Math.min(...lineVals) * 0.92 : Math.min(0, ...all) * 1.08;
  const y = (v: number) => H - pad - (v - lmin) / (lmax - lmin || 1) * (H - pad * 2);
  let rLabel = '';
  const right = p.right ? (() => {
    const rv = s.map(p.right!.v); const nums = rv.filter((v): v is number => v != null);
    const rmax = Math.max(1, ...nums.map(Math.abs)) * 1.08, rmin = Math.min(0, ...nums) * 1.08;
    const yr = (v: number) => H - pad - (v - rmin) / (rmax - rmin || 1) * (H - pad * 2);
    rLabel = p.right!.f(rmax / 1.08);
    return rv.map((v, i) => v == null ? null : <rect key={'r' + i} x={i * bw + bw * 0.15} width={bw * 0.7} y={Math.min(yr(v), yr(0))} height={Math.abs(yr(v) - yr(0))} fill={p.right!.c} opacity={p.right!.op ?? 0.25} />);
  })() : null;
  const f = p.f ?? ((v: number) => fmt(v));
  return (
    <>
      <div className="flex justify-between gap-2 text-xs text-slate-600 mt-3 mb-0.5"><span>{p.t}</span><span className="font-mono text-[10.5px] text-slate-400">{p.right ? `лев. до ${f(lmax / 1.08)} · прав. до ${rLabel}` : `до ${f(lmax / 1.08)}`}</span></div>
      <div className="border-b border-slate-200">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H, width: '100%', display: 'block' }}>
          {right}
          {(p.stack ?? []).map((b, k) => s.map((r, i) => {
            const below = (p.stack ?? []).slice(0, k).reduce((a, x) => a + (x.v(r) ?? 0), 0); const v = b.v(r) ?? 0;
            if (!v) return null;
            const c = typeof b.c === 'function' ? b.c(v) : b.c;
            return <rect key={`${k}-${i}`} x={i * bw + bw * 0.12} width={bw * 0.76} y={y(below + Math.max(v, 0))} height={Math.abs(y(below) - y(below + v))} fill={c} />;
          }))}
          {lmin < 0 && <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="#BCC7C7" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
          {(p.lines ?? []).map((l, k) => {
            const pts = s.map((r, i) => [i * bw + bw / 2, l.v(r)] as const).filter((x) => x[1] != null && Number.isFinite(x[1]!));
            return <path key={k} d={pts.map((x, i) => `${i ? 'L' : 'M'}${x[0]},${y(x[1]!)}`).join('')} fill="none" stroke={l.c} strokeWidth={l.w ?? 2} strokeDasharray={l.dash} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>
      </div>
    </>
  );
}

export function MultiPanel({ series, panels, tip }: { series: any[]; panels: Panel[]; tip: (r: any) => ReactNode }) {
  const s = [...series].reverse(); // вчера слева
  const premium = usePremium();
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const w = box.current?.clientWidth ?? 1000;
  const at = (e: { clientX: number; clientY: number }) => { const rc = box.current!.getBoundingClientRect(); const i = Math.max(0, Math.min(s.length - 1, Math.floor((e.clientX - rc.left) / rc.width * s.length))); return { i, x: (i + 0.5) / s.length * rc.width, y: e.clientY - rc.top }; };
  // телефон: касание показывает день, повторное касание того же дня или касание вне графика — скрывает
  useEffect(() => {
    if (!hover) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setHover(null); };
    window.addEventListener('pointerdown', off); return () => window.removeEventListener('pointerdown', off);
  }, [!!hover]);
  const tipW = Math.min(300, w);
  return (
    <div ref={box} className="relative" onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
      onPointerDown={(e) => { if (e.pointerType === 'mouse') return; const h = at(e); setHover((o) => (o && o.i === h.i ? null : h)); }}
      onPointerMove={(e) => e.pointerType === 'mouse' && setHover(at(e))}>
      {panels.map((p) => (p.premium && !premium
        // настоящих данных нет — рисуем правдоподобную кривую и размываем
        ? <Locked key={p.t}><PanelSvg p={{ ...p, stack: undefined, right: undefined, lines: [{ v: (r: any) => fakeValue(p.t + r.key), c: p.lines?.[0]?.c ?? (typeof p.stack?.[0]?.c === 'string' ? p.stack[0].c as string : C.fg) }] }} s={s} /></Locked>
        : <PanelSvg key={p.t} p={p} s={s} />))}
      <div className="relative h-[18px] text-[10.5px] text-slate-400 font-mono">
        {s.map((r, i) => (i % Math.max(1, Math.ceil(s.length / 10)) === 0 ? <span key={r.key} className="absolute -translate-x-1/2 top-1 whitespace-nowrap" style={{ left: `${(i + 0.5) / s.length * 100}%` }}>{dm(r.key)}</span> : null))}
      </div>
      {hover && s[hover.i] && <>
        <div className="absolute top-0 bottom-[18px] w-px bg-slate-900/35 pointer-events-none" style={{ left: hover.x }} />
        <div className="absolute z-20 bg-white border border-slate-200 rounded-xl shadow-lg text-[12.5px] pointer-events-none"
          style={{ width: tipW, left: Math.max(0, Math.min(w - tipW, hover.x + 320 > w ? hover.x - 312 : hover.x + 12)), top: Math.max(0, hover.y - 80) }}>{tip(s[hover.i])}</div>
      </>}
    </div>
  );
}

export const Legend = ({ items }: { items: [string, string][] }) => (
  <div className="flex flex-wrap gap-3 text-[11.5px] text-slate-600">{items.map(([c, l]) => <span key={l} className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: c }} />{l}</span>)}</div>
);

// Подсказка дня: заказы, реклама, цена, прибыль по шагам
export function DayTip({ r, basis, target }: { r: any; basis: 'orders' | 'accr'; target: number }) {
  const L = dayLabel(r.key);
  const premium = usePremium();
  const row = (l: string, v: string, c = '') => <><span className="text-slate-500">{l}</span><span className={`font-mono tabular-nums text-right ${c}`}>{v}</span></>;
  return (
    <div>
      <div className="px-3.5 pt-2.5 pb-1.5 font-semibold">{L.a}, {L.b}</div>
      <div className="px-3.5 pb-2 grid grid-cols-[1fr_auto] gap-y-0.5">{row('Заказы', `${fmt(r.orders)} · рекл. ${fmt(r.adOrders)} / орг. ${fmt(r.org)}`)}{row('Корзины', premium ? `${fmt(r.carts)} · рекл. ${fmt(r.adCarts)}` : `рекл. ${fmt(r.adCarts)} · всего — Premium Plus`)}{row('Показы', premium ? fmt(r.views) : 'Premium Plus', premium ? '' : 'text-amber-700')}</div>
      <div className="px-3.5 py-2 border-t border-slate-100 grid grid-cols-[1fr_auto] gap-y-0.5">{row('Реклама', rub(r.ads))}{row('ДРР', pc(r.drr))}{r.cpc != null && row('Цена клика', rub(r.cpc, 1))}</div>
      <div className="px-3.5 py-2 border-t border-slate-100 grid grid-cols-[1fr_auto] gap-y-0.5">
        {r.price != null && row('Цена продажи', rub(r.price))}{r.site != null && row('На сайте', `${rub(r.site)} · −${pc(r.price ? 1 - r.site / r.price : null, 0)}`)}
      </div>
      <div className="px-3.5 py-2 border-t border-slate-100 grid grid-cols-[1fr_auto] gap-y-0.5">
        {row(basis === 'accr' ? 'Начислено, шт' : 'Выкуп (прогноз), шт', fmt(r.units, 1))}{row('Прибыль до рекламы', rub(r.gross))}{row('− Реклама', rub(-r.ads), 'text-red-700')}{row('− Налог', rub(-r.tax), 'text-red-700')}
        {row('= Прибыль за день', rub(r.profit), `font-semibold ${r.profit < 0 ? 'text-red-700' : ''}`)}{row('на 1 шт · маржа', `${rub(r.perUnit)} · ${pc(r.margin)}`, r.margin != null && r.margin * 100 < target ? 'text-red-700' : '')}
      </div>
    </div>
  );
}

// Кластеры: заказы покупателей (свой/привезено) + остаток FBO + поставки
export function Clusters({ clusters, dates }: { clusters: any[]; dates: string[] }) {
  const list = clusters.filter((c) => c.total > 0 || c.days.some((x: any) => (x.stock ?? 0) > 0 || x.sup > 0)).slice(0, 8);
  if (!list.length) return null;
  const W = 300, H = 90;
  return (
    <div className="grid gap-x-6 gap-y-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {list.map((c) => {
        const ds = [...c.days].reverse(), n = ds.length, bw = W / Math.max(1, n);
        const mx = Math.max(1, ...ds.map((x: any) => x.own + x.other)) * 1.1, smx = Math.max(1, ...ds.map((x: any) => x.stock ?? 0)) * 1.1;
        const y = (v: number) => H - v / mx * H, ys = (v: number) => H - v / smx * H;
        const last = c.days[c.days.length - 1]?.stock;
        const pts = ds.map((x: any, i: number) => (x.stock == null ? null : [i * bw + bw / 2, ys(x.stock)])).filter(Boolean) as number[][];
        return (
          <div key={c.name} className="min-w-0">
            <div className="flex justify-between gap-2 text-[12px]"><span className="truncate font-medium" title={c.name}>{c.name}</span><span className="font-mono text-slate-500 shrink-0">{c.total} шт · {c.total ? Math.round(c.local / c.total * 100) : 0}%</span></div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full mt-1" style={{ height: H }}>
              {ds.map((x: any, i: number) => (x.stock === 0 ? <rect key={'b' + i} x={i * bw} width={bw} y={0} height={H} fill="rgba(208,59,59,.08)" /> : null))}
              {ds.map((x: any, i: number) => <g key={i}><rect x={i * bw + 1} width={Math.max(1, bw - 2)} y={y(x.own)} height={H - y(x.own)} fill={C.fbo} /><rect x={i * bw + 1} width={Math.max(1, bw - 2)} y={y(x.own + x.other)} height={y(x.own) - y(x.own + x.other)} fill={C.fbs} /></g>)}
              {pts.length > 1 && <path d={pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('')} fill="none" stroke={C.stock} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />}
              {ds.map((x: any, i: number) => (x.sup ? <path key={'s' + i} d={`M${i * bw + bw / 2 - 5},${H} l5,-9 l5,9z`} fill={C.sup} /> : null))}
            </svg>
            <div className="flex justify-between text-[10.5px] text-slate-500 font-mono"><span>{dates.length ? dm(dates[dates.length - 1]) : ''}</span><span className={last === 0 ? 'text-red-700' : ''}>{last != null ? `остаток ${fmt(last)}` : ''}</span><span>{dates.length ? dm(dates[0]) : ''}</span></div>
          </div>
        );
      })}
    </div>
  );
}
export function Flows({ clusters, shippedFrom }: { clusters: any[]; shippedFrom: { scheme: string; cluster: string; qty: number }[] }) {
  const rows = clusters.filter((c) => c.total > 0).slice(0, 9);
  if (!rows.length) return null;
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <div className="grid md:grid-cols-2 gap-6">
      <div className="space-y-1.5"><div className="text-xs text-slate-500">Кластер покупателя</div>
        {rows.map((r) => (
          <div key={r.name} className="grid items-center gap-2 text-sm" style={{ gridTemplateColumns: 'minmax(80px,170px) 1fr 80px' }}>
            <span className="truncate" title={r.name}>{r.name}</span>
            <div className="flex h-3.5 gap-0.5"><i className="h-full rounded-sm" style={{ width: `${r.local / max * 100}%`, background: C.fbo }} /><i className="h-full rounded-sm" style={{ width: `${(r.total - r.local) / max * 100}%`, background: C.fbs }} /></div>
            <span className="text-right font-mono text-xs">{r.total} · {Math.round(r.local / r.total * 100)}%</span>
          </div>
        ))}
      </div>
      <div><div className="text-xs text-slate-500 mb-1.5">Откуда отгружали</div>
        <table className="w-full text-sm"><tbody>{shippedFrom.slice(0, 10).map((f) => (
          <tr key={f.scheme + f.cluster} className="border-t border-slate-100"><td className="py-1 pr-2"><span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={{ background: f.scheme === 'FBO' ? 'rgba(42,120,214,.12)' : 'rgba(224,162,27,.18)' }}>{f.scheme}</span></td><td>{f.cluster}</td><td className="text-right font-mono">{fmt(f.qty)}</td></tr>
        ))}</tbody></table>
      </div>
    </div>
  );
}
