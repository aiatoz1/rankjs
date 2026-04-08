import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { runAudit } from '@/lib/audit-engine';
import { getPlanFeatures } from '@/lib/usage';
import type { CategoryScores, CategoryScore } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { auditId } = await req.json();
    if (!auditId) return NextResponse.json({ error: 'auditId required' }, { status: 400 });

    // Load original audit
    const original = await prisma.audit.findUnique({
      where: { id: auditId },
      include: { user: true },
    });

    if (!original) return NextResponse.json({ error: 'Audit not found' }, { status: 404 });
    if (original.userId !== session.user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const features = getPlanFeatures((original.user.plan ?? 'trial') as any);
    const includeGEO = features.hasGEO || original.user.role === 'admin';

    // Re-run audit on the same URL
    const newResult = await runAudit(
      original.url,
      original.focusTopic ?? '',
      includeGEO,
    );

    // Save verification audit
    const verificationAudit = await prisma.audit.create({
      data: {
        userId: session.user.id,
        url: original.url,
        builder: original.builder,
        pageType: original.pageType,
        focusTopic: original.focusTopic,
        brandName: original.brandName,
        score: newResult.score,
        categoryScores: newResult.categoryScores as any,
        rawData: newResult.rawData as any,
        isSPA: newResult.rawData.isSPA,
        isParked: newResult.rawData.isParked,
        verificationOfId: auditId,
      },
    });

    // Build comparison
    const originalScores = original.categoryScores as unknown as CategoryScores;
    const newScores = newResult.categoryScores;
    const scoreDelta = newResult.score - original.score;

    const comparison = buildComparison(originalScores, newScores);

    return NextResponse.json({
      verificationId: verificationAudit.id,
      originalScore: original.score,
      newScore: newResult.score,
      scoreDelta,
      scoreImproved: scoreDelta > 0,
      comparison,
      newCategoryScores: newResult.categoryScores,
      verifiedAt: verificationAudit.createdAt,
    });

  } catch (err) {
    console.error('[/api/audit/verify]', err);
    const message = err instanceof Error ? err.message : 'Verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function buildComparison(original: CategoryScores, updated: CategoryScores) {
  const categories = ['basic', 'content', 'links', 'schema'] as const;

  return categories.map(catId => {
    const orig = original[catId] as CategoryScore;
    const upd = updated[catId] as CategoryScore;

    if (!orig || !upd) return null;

    const checkComparisons = upd.checks.map(newCheck => {
      const oldCheck = orig.checks.find(c => c.id === newCheck.id);
      const prevStatus = oldCheck?.status ?? 'fail';
      const prevEarned = oldCheck?.earned ?? 0;
      const changed = prevStatus !== newCheck.status;
      const improved = newCheck.earned > prevEarned;
      const worsened = newCheck.earned < prevEarned;

      return {
        id: newCheck.id,
        label: newCheck.label,
        prevStatus,
        newStatus: newCheck.status,
        prevEarned,
        newEarned: newCheck.earned,
        max: newCheck.pts,
        changed,
        improved,
        worsened,
      };
    });

    return {
      category: catId,
      prevEarned: orig.earned,
      newEarned: upd.earned,
      max: upd.max,
      delta: upd.earned - orig.earned,
      checks: checkComparisons,
    };
  }).filter(Boolean);
}
