import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const email = 'sales@aiatoz.com';
  const password = 'Mavericks77!';
  const hash = await bcrypt.hash(password, 12);

  const admin = await prisma.user.upsert({
    where: { email },
    update: { role: 'admin', plan: 'pro', creditsLimit: 999999 },
    create: {
      email,
      name: 'RankJS Admin',
      role: 'admin',
      plan: 'pro',
      creditsLimit: 999999,
      creditsUsed: 0,
    },
  });

  // Create credentials account for NextAuth
  await prisma.account.upsert({
    where: {
      provider_providerAccountId: {
        provider: 'credentials',
        providerAccountId: email,
      },
    },
    update: { access_token: hash },
    create: {
      userId: admin.id,
      type: 'credentials',
      provider: 'credentials',
      providerAccountId: email,
      access_token: hash,
    },
  });

  console.log(`✅ Admin seeded: ${email}`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
