import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { generateOptimization, buildPromptString, checkTopicLock } from '@/lib/fix-prompts';
import { getUsageStatus, deductCredit, checkCacheHit } from '@/lib/usage';
import type { Builder, PageType } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const {
      auditId,
      primaryTopic,   // user may override or provide after topic lock
      forceRegenerate = false,
    } = body;

    if (!auditId) return NextResponse.json({ error: 'auditId is required' }, { status: 400 });

    // Load audit
    const audit = await prisma.audit.findUnique({
      where: { id: auditId },
      include: { user: true },
    });

    if (!audit) return NextResponse.json({ error: 'Audit not found' }, { status: 404 });
    if (audit.userId !== session.user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const rawData = audit.rawData as any;

    // Topic lock check — must happen before credit deduction
    const effectiveTopic = primaryTopic || audit.focusTopic || '';
    const topicLock = checkTopicLock(rawData, effectiveTopic);

    if (topicLock.required) {
      return NextResponse.json({
        topicLockRequired: true,
        reasons: topicLock.reasons,
        confidence: topicLock.confidence,
      }, { status: 200 });
    }

    // Check usage
    const usage = await getUsageStatus(session.user.id);
    if (!usage.canOptimize) {
      return NextResponse.json({
        error: 'No optimization credits remaining',
        creditsRemaining: 0,
        plan: usage.plan,
        upgradeRequired: true,
      }, { status: 402 });
    }

    // Check 24-hour cache (skip if forceRegenerate)
    if (!forceRegenerate) {
      const cacheResult = await checkCacheHit(
        session.user.id, audit.url, effectiveTopic, audit.pageType,
      );
      if (cacheResult.hit && cacheResult.fix) {
        return NextResponse.json({
          fromCache: true,
          cachedAt: cacheResult.fix.cachedAt,
          promptText: cacheResult.fix.outputText,
          creditsRemaining: usage.creditsRemaining,
        });
      }
    }

    // Infer brand name
    const brand = audit.brandName
      || rawData.ogTags?.['og:site_name']
      || inferBrandFromTitle(rawData.title, audit.url);

    // Generate optimization
    const { output, promptString } = await generateOptimization({
      brand,
      topic: effectiveTopic,
      pageType: audit.pageType as PageType,
      builder: audit.builder as Builder,
      url: audit.url,
      rawData,
      targetLocation: '',
      confidence: topicLock.confidence,
      isPro: audit.user.plan === 'pro' || audit.user.role === 'admin',
    });

    // Deduct credit
    await deductCredit(session.user.id);

    // Save fix
    const fix = await prisma.fix.create({
      data: {
        userId: session.user.id,
        auditId,
        outputJson: output as any,
        outputText: promptString,
        cachedAt: new Date(),
        regenerated: forceRegenerate,
      },
    });

    // Update audit with topic if it was provided via topic lock flow
    if (primaryTopic && !audit.focusTopic) {
      await prisma.audit.update({
        where: { id: auditId },
        data: { focusTopic: primaryTopic },
      });
    }

    const updatedUsage = await getUsageStatus(session.user.id);

    return NextResponse.json({
      id: fix.id,
      fromCache: false,
      promptText: promptString,
      output,
      validationPassed: output.validationPassed,
      validationWarnings: output.validationWarnings,
      regenerateCount: output.regenerateCount,
      creditsRemaining: updatedUsage.creditsRemaining,
      creditsUsed: updatedUsage.creditsUsed,
    });

  } catch (err) {
    console.error('[/api/fix]', err);
    const message = err instanceof Error ? err.message : 'Optimization failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function inferBrandFromTitle(title: string, url: string): string {
  if (title) {
    const parts = title.split(/[\|\-–—]/);
    if (parts[0]?.trim().length > 2) return parts[0].trim();
  }
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '');
    return hostname.split('.')[0]
      .replace(/-/g, ' ')
      .split(' ')
      .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  } catch {
    return 'Your Brand';
  }
}
