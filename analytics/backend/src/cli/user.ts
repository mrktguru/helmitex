// Пользователи: добавить или сменить пароль, удалить, список.
//   node dist/cli/user.js set <логин> <пароль>
//   node dist/cli/user.js delete <логин>
//   node dist/cli/user.js list
import argon2 from 'argon2';
import prisma from '../prisma';

async function main() {
  const [cmd, loginRaw, password] = process.argv.slice(2);
  const login = loginRaw?.trim().toLowerCase();
  if (cmd === 'set' && login && password) {
    if (password.length < 8) throw new Error('Пароль — не короче 8 символов');
    const passwordHash = await argon2.hash(password);
    await prisma.anUser.upsert({ where: { login }, create: { login, passwordHash }, update: { passwordHash } });
    console.log(`Готово: ${login}`);
  } else if (cmd === 'delete' && login) {
    await prisma.anUser.delete({ where: { login } });
    console.log(`Удалён: ${login}`);
  } else if (cmd === 'list') {
    for (const u of await prisma.anUser.findMany({ orderBy: { createdAt: 'asc' } })) console.log(`${u.login}\t${u.createdAt.toISOString().slice(0, 10)}`);
  } else {
    console.log('Использование: user set <логин> <пароль> | user delete <логин> | user list');
    process.exitCode = 1;
  }
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
