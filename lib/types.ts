// ─── Plan limits ────────────────────────────────────────────────────────────

export const PLAN_LIMITS = {
  trial:    { credits: 1,   batchMax: 0,  hasGEO: false, hasDomainSettings: false, hasHistory: false, hasBatch: false },
  standard: { credits: 50,  batchMax: 0,  hasGEO: false, hasDomainSettings: false, hasHistory: false, hasBatch: false },
  pro:      { credits: 150, batchMax: 10, hasGEO: true,  hasDomainSettings: true,  hasHistory: true,  hasBatch: true  },
} as const;

export type Plan = keyof typeof PLAN_LIMITS;
export type Builder = 'lovable' | 'replit' | 'bolt' | 'cursor' | 'generic';
export type PageType = 'homepage' | 'landing' | 'service' | 'blog' | 'pricing' | 'about' | 'contact' | 'docs' | 'other';
export type Tone = 'professional' | 'friendly' | 'technical';
export type Audience = 'consumers' | 'business' | 'government' | 'mixed';
export type CheckStatus = 'pass' | 'warn' | 'fail';

// ─── Audit types ─────────────────────────────────────────────────────────────

export interface CheckResult {
  id: string;
  label: string;
  desc: string;
  pts: number;
  earned: number;
  status: CheckStatus;
}

export interface CategoryScore {
  earned: number;
  max: number;
  checks: CheckResult[];
}

export interface CategoryScores {
  basic: CategoryScore;
  content: CategoryScore;
  links: CategoryScore;
  schema: CategoryScore;
  geo?: CategoryScore; // Pro only
}

export interface RawPageData {
  title: string;
  metaDesc: string;
  canonical: string;
  robots: string;
  h1: string;
  h2s: string[];
  wordCount: number;
  internalLinks: { href: string; anchor: string; nofollow: boolean }[];
  outboundLinks: { href: string; anchor: string; nofollow: boolean }[];
  jsonLdBlocks: object[];
  ogTags: Record<string, string>;
  twitterTags: Record<string, string>;
  images: { src: string; alt: string }[];
  detectedRoutes: string[];
  isParked: boolean;
  isSPA: boolean;
  renderedViaSPA: boolean;
  parkedIndicators: string[];
}

export interface AuditResult {
  score: number;
  categoryScores: CategoryScores;
  rawData: RawPageData;
  potentialScore: number; // score if all fixable issues resolved
}

// ─── Fix / optimization types ─────────────────────────────────────────────────

export interface FAQItem {
  q: string;
  a: string;
}

export interface InternalLinkSuggestion {
  path: string;
  anchor: string;
  exists: boolean; // detected in page routes
}

export interface OptimizationOutput {
  // Metadata
  title: string;
  metaDesc: string;
  ogTitle: string;
  ogDesc: string;
  twitterCard: string;
  canonical: string;
  // Content
  h1: string;
  answerBlock: string;
  faqs: FAQItem[];
  faqSchema: object;
  // Links & technical
  internalLinks: InternalLinkSuggestion[];
  sitemapNote: string;
  robotsNote?: string; // Pro only
  // Placement instructions
  placement: {
    h1: string;
    answerBlock: string;
    faqs: string;
    jsonLd: string;
    metadata: string;
  };
  // Meta
  variables: {
    brand: string;
    pageType: PageType;
    builder: Builder;
    primaryTopic: string;
    targetLocation: string;
    confidence: 'High' | 'Medium' | 'Low';
    siteIntent: string;
  };
  // Validation
  validationPassed: boolean;
  validationWarnings: string[];
  regenerateCount: number;
}

// ─── Topic lock ───────────────────────────────────────────────────────────────

export interface TopicLockResult {
  required: boolean;
  reasons: string[];
  confidence: 'High' | 'Medium' | 'Low';
}

// ─── Domain settings ──────────────────────────────────────────────────────────

export interface DomainSettings {
  brandName?: string;
  primaryTopic?: string;
  secondaryTopic?: string;
  targetLocation?: string;
  tone: Tone;
  audience: Audience;
  canonicalFormat: 'www' | 'non-www';
}

// ─── Usage ────────────────────────────────────────────────────────────────────

export interface UsageStatus {
  creditsUsed: number;
  creditsLimit: number;
  creditsRemaining: number;
  plan: Plan;
  isAdmin: boolean;
  canOptimize: boolean;
  warningLevel: 'none' | 'approaching' | 'critical' | 'exhausted';
}
