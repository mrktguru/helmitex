import { useEffect, useRef } from 'react';
import type React from 'react';

// Приём кодов со сканера Mindeo в режиме клавиатуры (USB HID).
// - символы берутся по физической клавише (e.code), поэтому русская раскладка не портит код;
// - разделитель GS (0x1D) наш Mindeo шлёт клавишей F12, стандартные сканеры — Ctrl+]; оба превращаем в GS.

export const GS = '\x1d';

const SHIFT_DIGITS: Record<string, string> = { '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')' };
const PUNCT: Record<string, [string, string]> = {
  Minus: ['-', '_'], Equal: ['=', '+'], BracketLeft: ['[', '{'], BracketRight: [']', '}'], Backslash: ['\\', '|'],
  Semicolon: [';', ':'], Quote: ["'", '"'], Comma: [',', '<'], Period: ['.', '>'], Slash: ['/', '?'], Backquote: ['`', '~'],
  Space: [' ', ' '], IntlBackslash: ['\\', '|'],
};

/** Символ по физической клавише (US-раскладка) — не зависит от включённой в системе раскладки */
export function charFromEvent(e: { key: string; code: string; shiftKey: boolean; getModifierState?: (k: string) => boolean }): string | null {
  const c = e.code;
  if (e.key && e.key.length === 1 && e.key.charCodeAt(0) < 128 && e.key.charCodeAt(0) >= 32) return e.key;
  if (e.key && e.key.length === 1 && e.key.charCodeAt(0) === 29) return GS;
  const caps = e.getModifierState?.('CapsLock');
  if (/^Key[A-Z]$/.test(c)) {
    const ch = c.slice(3);
    return (e.shiftKey !== !!caps) ? ch : ch.toLowerCase();
  }
  if (/^Digit\d$/.test(c)) return e.shiftKey ? SHIFT_DIGITS[c[5]] : c[5];
  if (/^Numpad\d$/.test(c)) return c[6];
  if (PUNCT[c]) return PUNCT[c][e.shiftKey ? 1 : 0];
  return null;
}

/** Клавиша означает GS: F12 без модификаторов (Mindeo), Ctrl+] (стандарт HID), сам символ 0x1D */
export function isGsKey(e: { key: string; code: string; keyCode?: number; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }) {
  if (e.key === GS || (e.key === 'Unidentified' && e.keyCode === 29)) return true;
  if (e.key === 'F12' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return true;
  return e.ctrlKey && (e.code === 'BracketRight' || e.key === ']');
}

/** Текстовые обозначения GS (\u001d, <GS>, {GS}, ␝) → настоящий GS */
export const normalizeGs = (s: string) => s.replace(/\\u001[dD]|<GS>|\{GS\}|␝/g, GS);

/**
 * onKeyDown для поля, куда сканируют коды ЧЗ: латиница по клавишам при любой раскладке, F12/Ctrl+] → GS.
 * Enter не трогает (обрабатывайте сами). Ручной ввод и Ctrl+V работают как обычно.
 */
export function scanKeyDown(e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, setValue: (v: string) => void) {
  const el = e.currentTarget;
  let text: string | null = null;
  if (isGsKey(e.nativeEvent)) text = GS;
  else if (!e.ctrlKey && !e.altKey && !e.metaKey) text = charFromEvent(e.nativeEvent);
  if (text == null) return;
  e.preventDefault();
  el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
  setValue(el.value);
}

const isField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/**
 * Скан, когда курсор не в поле ввода: ловим быстрые нажатия (сканер ~7 мс/символ) по всей странице.
 * Конец кода — Enter/Tab или пауза 150 мс. Ручной набор (медленный) отбрасывается.
 */
export function useScanner(onScan: (code: string) => void, enabled = true) {
  const cb = useRef(onScan);
  cb.current = onScan;
  useEffect(() => {
    if (!enabled) return;
    let buf = '';
    let first = 0;
    let timer: number | undefined;
    const finish = () => {
      window.clearTimeout(timer);
      const code = buf;
      const fast = code.length >= 8 && (performance.now() - first) / code.length < 40;
      buf = '';
      if (fast) cb.current(code);
    };
    const push = (ch: string) => {
      if (!buf) first = performance.now();
      buf += ch;
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 150);
    };
    const onDown = (e: KeyboardEvent) => {
      if (isField(e.target)) return;
      if (e.key === 'Enter' || e.key === 'Tab') { if (buf) { e.preventDefault(); finish(); } return; }
      // F12 — разделитель только внутри скана; отдельное нажатие открывает DevTools как обычно
      if (isGsKey(e) && (buf || e.key !== 'F12')) { e.preventDefault(); push(GS); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const ch = charFromEvent(e);
      if (ch == null) return;
      push(ch);
    };
    window.addEventListener('keydown', onDown, true);
    return () => { window.removeEventListener('keydown', onDown, true); window.clearTimeout(timer); };
  }, [enabled]);
}
