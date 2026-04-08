import { prisma } from './prisma';
import { PLAN_LIMITS } from './types';
import type { Plan, UsageStatus } from './types';

export async function getUsageStatus(userId: string): Promise<UsageStatus> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { creditsUsed: true, creditsLimit: true, plan: true, role: true, creditsReset: true },
  });

  if (!user) throw new Error('User not found');

  const isAdmin = user.role === 'admin';
  const plan = (user.plan as Plan) ?? 'trial';
  const planLimits = PLAN_LIMITS[plan];

  // Check if credits should reset (monthly)
  const now = new Date();
  const resetDate = new Date(user.creditsReset);
  const monthsSinceReset =
    (now.getFullYear() - resetDate.getFullYear()) * 12 +
    (now.getMonth() - resetDate.getMonth());

  let creditsUsed = user.creditsUsed;

  if (monthsSinceReset >= 1) {
    // Reset credits
    await prisma.user.update({
      where: { id: userId },
      data: { creditsUsed: 0, creditsReset: now },
    });
    creditsUsed = 0;
  }

  const creditsLimit = isAdmin ? 999999 : user.creditsLimit;
  const creditsRemaining = Math.max(0, creditsLimit - creditsUsed);
  const canOptimize = isAdmin || creditsRemaining > 0;

  const usagePct = creditsLimit > 0 ? creditsUsed / creditsLimit : 0;
  const warningLevel =
    creditsRemaining === 0 ? 'exhausted'
    : usagePct >= 0.95 ? 'critical'
    : usagePct >= 0.80 ? 'approaching'
    : 'none';

  return {
    creditsUsed,
    creditsLimit,
    creditsRemaining,
    plan,
    isAdmin,
    canOptimize,
    warningLevel,
  };
}

export async function deductCredit(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  if (user?.role === 'admin') return; // admins never deducted

  await prisma.user.update({
    where: { id: userId },
    data: { creditsUsed: { increment: 1 } },
  });
}

export async function checkCacheHit(
  userId: string,
  url: string,
  topic: string,
  pageType: string,
): Promise<{ hit: boolean; fix: { outputText: string; cachedAt: Date } | null }> {
  const cacheWindowMs = 24 * 60 * 60 * 1000; // 24 hours
  const since = new Date(Date.now() - cacheWindowMs);

  const fix = await prisma.fix.findFirst({
    where: {
      userId,
      audit: { url, focusTopic: topic, pageType },
      createdAt: { gte: since },
      regenerated: false,
    },
    orderBy: { createdAt: 'desc' },
    select: { outputText: true, cachedAt: true },
  });

  return fix ? { hit: true, fix } : { hit: false, fix: null };
}

export function getPlanFeatures(plan: Plan) {
  return PLAN_LIMITS[plan];
}
