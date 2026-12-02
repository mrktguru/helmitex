// Пользователи: добавить или сменить пароль, удалить, список.
//   node dist/cli/user.js set <email> <пароль>
//   node dist/cli/user.js delete <email>
//   node dist/cli/user.js list
import argon2 from 'argon2';
import prisma from '../prisma';

async function main() {
  const [cmd, emailRaw, password] = process.argv.slice(2);
  const email = emailRaw?.trim().toLowerCase();
  if (cmd === 'set' && email && password) {
    if (password.length < 8) throw new Error('Пароль — не короче 8 символов');
    const passwordHash = await argon2.hash(password);
    await prisma.anUser.upsert({ where: { email }, create: { email, passwordHash }, update: { passwordHash } });
    console.log(`Готово: ${email}`);
  } else if (cmd === 'delete' && email) {
    await prisma.anUser.delete({ where: { email } });
    console.log(`Удалён: ${email}`);
  } else if (cmd === 'list') {
    for (const u of await prisma.anUser.findMany({ orderBy: { createdAt: 'asc' } })) console.log(`${u.email}\t${u.createdAt.toISOString().slice(0, 10)}`);
  } else {
    console.log('Использование: user set <email> <пароль> | user delete <email> | user list');
    process.exitCode = 1;
  }
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
