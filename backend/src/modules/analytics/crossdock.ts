// Кросс-докинг в юнит-экономике: Ozon списывает его на поставку (без SKU), поэтому на 1 шт — оценкой:
//   литраж × средний тариф за 1 л + (приём грузоместа + доставка ПВЗ → СЦ) ÷ штук в грузоместе.
// Средний тариф — взвешенный: кластеры — куда отгружался товар (FBO-заказы по кластеру отгрузки за 90 дней),
// зоны приёма поставки — по долям из настроек. Решение 07.12.2026.
import { XDOCK_TARIFFS } from './xdockTariffs';

export interface XdockCfg {
  mode: 'auto' | 'on' | 'off'; // auto — если в начислениях магазина есть кросс-докинг
  zones: { zone: string; share: number }[]; // зоны приёма поставки и их доли, %
  pack: 'box' | 'pallet';
  placeFee: number; pvzFee: number; perPlace: number; // ₽ за грузоместо, ₽ за грузоместо, шт в грузоместе
}
export const DEFAULT_XDOCK: XdockCfg = {
  mode: 'auto', zones: [{ zone: 'Москва и МО', share: 50 }, { zone: 'Санкт-Петербург', share: 50 }], pack: 'box', placeFee: 15, pvzFee: 40, perPlace: 10,
};
export const XDOCK_ZONES = Object.keys(XDOCK_TARIFFS).sort((a, b) => a.localeCompare(b, 'ru'));

/** Средний тариф за 1 л. weights — кластер → штук (пусто — простое среднее по кластерам зоны) */
export function xdockRate(cfg: XdockCfg, weights: Map<string, number>): number | null {
  const col = cfg.pack === 'pallet' ? 0 : 1;
  let zs = 0, zr = 0;
  for (const z of cfg.zones) {
    const t = XDOCK_TARIFFS[z.zone]; if (!t || !(z.share > 0)) continue;
    let w = 0, r = 0;
    for (const [cl, q] of weights) { const x = t[cl]; if (x && q > 0) { w += q; r += q * x[col]; } }
    if (!w) { const all = Object.values(t); if (!all.length) continue; w = all.length; r = all.reduce((a, x) => a + x[col], 0); }
    zs += z.share; zr += z.share * (r / w);
  }
  return zs > 0 ? zr / zs : null;
}
export const xdockFixed = (cfg: XdockCfg) => (cfg.perPlace > 0 ? (cfg.placeFee + cfg.pvzFee) / cfg.perPlace : 0);
