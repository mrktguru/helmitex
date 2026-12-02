// Копирует модуль «Аналитика» из портала в самостоятельное приложение.
// Источник один — backend/src/modules/analytics и frontend/src/modules/analytics портала;
// копии в analytics/*/src/module не хранятся в git и обновляются перед каждой сборкой.
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pairs = [
  ['backend/src/modules/analytics', 'analytics/backend/src/module'],
  ['frontend/src/modules/analytics', 'analytics/frontend/src/module'],
];
for (const [from, to] of pairs) {
  const src = join(root, from), dst = join(root, to);
  if (!existsSync(src)) {
    // сборка на сервере: модуль уже скопирован вместе с исходниками
    if (existsSync(dst)) continue;
    console.error(`Нет модуля: ${src}`); process.exit(1);
  }
  rmSync(dst, { recursive: true, force: true });
  cpSync(src, dst, { recursive: true, filter: (p) => !p.endsWith('README.md') });
  writeFileSync(join(dst, '.generated'), `Копия ${from}. Не править здесь — правки делать в портале.\n`);
  console.log(`модуль: ${from} → ${to}`);
}
