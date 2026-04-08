import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { runAudit } from '@/lib/audit-engine';
import { getPlanFeatures } from '@/lib/usage';

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { url, builder = 'lovable', pageType = 'homepage', focusTopic = '', brandName = '' } = body;

    if (!url) return NextResponse.json({ error: 'URL is required' }, { status: 400 });

    // Normalize URL
    let normalizedUrl = url.trim();
    if (!normalizedUrl.startsWith('http')) normalizedUrl = 'https://' + normalizedUrl;

    // Get user plan for GEO module access
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { plan: true, role: true },
    });
    const features = getPlanFeatures((user?.plan ?? 'trial') as any);
    const includeGEO = features.hasGEO || user?.role === 'admin';

    // Run the audit
    const auditResult = await runAudit(normalizedUrl, focusTopic, includeGEO);

    // Save to database
    const audit = await prisma.audit.create({
      data: {
        userId: session.user.id,
        url: normalizedUrl,
        builder,
        pageType,
        focusTopic: focusTopic || null,
        brandName: brandName || null,
        score: auditResult.score,
        categoryScores: auditResult.categoryScores as any,
        rawData: auditResult.rawData as any,
        isSPA: auditResult.rawData.isSPA,
        isParked: auditResult.rawData.isParked,
      },
    });

    return NextResponse.json({
      id: audit.id,
      score: auditResult.score,
      potentialScore: auditResult.potentialScore,
      categoryScores: auditResult.categoryScores,
      rawData: {
        title: auditResult.rawData.title,
        metaDesc: auditResult.rawData.metaDesc,
        h1: auditResult.rawData.h1,
        h2s: auditResult.rawData.h2s,
        wordCount: auditResult.rawData.wordCount,
        isSPA: auditResult.rawData.isSPA,
        isParked: auditResult.rawData.isParked,
        renderedViaSPA: auditResult.rawData.renderedViaSPA,
        parkedIndicators: auditResult.rawData.parkedIndicators,
        detectedRoutes: auditResult.rawData.detectedRoutes,
      },
      url: normalizedUrl,
      builder,
      pageType,
      focusTopic,
      createdAt: audit.createdAt,
    });

  } catch (err) {
    console.error('[/api/audit]', err);
    const message = err instanceof Error ? err.message : 'Audit failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const audits = await prisma.audit.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, url: true, score: true, builder: true,
        pageType: true, focusTopic: true, isSPA: true,
        isParked: true, createdAt: true,
      },
    });

    return NextResponse.json({ audits });

  } catch (err) {
    console.error('[/api/audit GET]', err);
    return NextResponse.json({ error: 'Failed to fetch audits' }, { status: 500 });
  }
}
