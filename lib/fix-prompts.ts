import Anthropic from '@anthropic-ai/sdk';
import type {
  OptimizationOutput,
  FAQItem,
  InternalLinkSuggestion,
  TopicLockResult,
  RawPageData,
  Builder,
  PageType,
} from './types';

// ─── Constants ────────────────────────────────────────────────────────────────

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

const BANNED_PHRASES = [
  'trusted by', 'industry-leading', 'leading provider', 'leading software',
  'leading platform', '#1', 'number one', 'best-in-class', 'world-class',
  'compliant', 'compliance', 'ensures compliance', 'meets all requirements',
  'guaranteed', 'guarantee', 'ensures', 'ensuring', 'maximizes', 'maximizing',
  'maximise', 'proven results', 'proven solution',
];

const BUILDER_LABELS: Record<Builder, string> = {
  lovable: 'Lovable',
  replit: 'Replit',
  bolt: 'Bolt',
  cursor: 'Cursor',
  generic: 'your project',
};

const BUILDER_HEAD_NOTE: Record<Builder, string> = {
  lovable: 'Apply metadata in the global head config or index.html in Lovable.',
  replit: 'Apply metadata in your HTML template or head component in Replit.',
  bolt: 'Apply metadata in the entry HTML file or layout component in Bolt.',
  cursor: 'Search for the <head> section in your layout files and apply there.',
  generic: 'Apply metadata in your HTML <head> section.',
};

// ─── Topic lock detection ─────────────────────────────────────────────────────

export function checkTopicLock(
  rawData: RawPageData,
  userProvidedTopic: string,
): TopicLockResult {
  if (userProvidedTopic.trim()) {
    return { required: false, reasons: [], confidence: 'High' };
  }

  const reasons: string[] = [];

  if (rawData.isParked) {
    reasons.push('Page appears to be a parked domain or placeholder site');
    rawData.parkedIndicators.forEach(ind => reasons.push(`Detected: "${ind}"`));
  }

  if (rawData.wordCount < 80) {
    reasons.push(`Very thin content (${rawData.wordCount} words) — cannot reliably detect topic`);
  }

  if (!rawData.h1 && rawData.wordCount < 200) {
    reasons.push('No H1 tag and limited body content — topic is ambiguous');
  }

  const titleLooksGeneric = !rawData.title || rawData.title.length < 10
    || /resources|information|welcome to/i.test(rawData.title);
  if (titleLooksGeneric && reasons.length > 0) {
    reasons.push('Title does not reveal business purpose');
  }

  if (reasons.length > 0) {
    return { required: true, reasons, confidence: 'Low' };
  }

  // Moderate confidence — we can infer but warn
  const confidence = rawData.wordCount > 300 && rawData.h1 ? 'High' : 'Medium';
  return { required: false, reasons: [], confidence };
}

// ─── Classify page intent from raw data ──────────────────────────────────────

function classifySiteIntent(rawData: RawPageData): string {
  const text = [rawData.title, rawData.metaDesc, rawData.h1, ...rawData.h2s].join(' ').toLowerCase();
  if (/pricing|subscribe|plan|per month|saas|software/.test(text)) return 'saas';
  if (/shop|cart|buy now|add to cart|ecommerce|product/.test(text)) return 'ecommerce';
  if (/plumber|lawyer|dentist|contractor|local|near me|city|county/.test(text)) return 'local_service';
  if (/blog|article|post|news|guide|tutorial/.test(text)) return 'content';
  if (/nonprofit|donate|volunteer|charity|gov/.test(text)) return 'nonprofit';
  return 'unknown';
}

function inferBrandName(rawData: RawPageData, url: string): string {
  // Try OG tags first
  if (rawData.ogTags['og:site_name']) return rawData.ogTags['og:site_name'];
  // Try title — often "Brand | Tagline" or "Brand - Tagline"
  const titleParts = rawData.title.split(/[\|\-–—]/);
  if (titleParts.length > 1 && titleParts[0].trim().length > 2) return titleParts[0].trim();
  // Fall back to domain
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '');
    return hostname.split('.')[0].replace(/-/g, ' ')
      .split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  } catch {
    return 'Your Brand';
  }
}

// ─── Validation gate ──────────────────────────────────────────────────────────

interface ValidationResult {
  passed: boolean;
  errors: string[];
}

function validateOutput(output: OptimizationOutput): ValidationResult {
  const errors: string[] = [];

  // Character length checks
  if (output.title.length < 50 || output.title.length > 65) {
    errors.push(`Title is ${output.title.length} chars — must be 50–65`);
  }
  if (output.metaDesc.length < 140 || output.metaDesc.length > 165) {
    errors.push(`Meta description is ${output.metaDesc.length} chars — must be 140–165`);
  }

  // Answer block
  const answerWords = output.answerBlock.trim().split(/\s+/).length;
  if (answerWords < 60 || answerWords > 90) {
    errors.push(`Answer block is ${answerWords} words — must be 60–90`);
  }

  // Answer block must start with brand name
  const brandLower = output.variables.brand.toLowerCase();
  if (!output.answerBlock.toLowerCase().startsWith(brandLower) &&
      !output.answerBlock.toLowerCase().startsWith('the ' + brandLower)) {
    errors.push(`Answer block must start with the brand name "${output.variables.brand}"`);
  }

  // FAQ: 4–5 questions, brand appears in majority
  if (output.faqs.length < 4 || output.faqs.length > 5) {
    errors.push(`FAQ has ${output.faqs.length} questions — must be 4–5`);
  }

  const faqsWithBrand = output.faqs.filter(faq =>
    faq.q.toLowerCase().includes(brandLower)
  ).length;
  if (faqsWithBrand < 2) {
    errors.push(`FAQ questions must reference the brand name in at least 2 of 5 questions`);
  }

  // Duplicate FAQ check (simple substring similarity)
  const questions = output.faqs.map(f => f.q.toLowerCase());
  for (let i = 0; i < questions.length; i++) {
    for (let j = i + 1; j < questions.length; j++) {
      const wordsA = new Set(questions[i].split(/\s+/));
      const wordsB = new Set(questions[j].split(/\s+/));
      const common = [...wordsA].filter(w => wordsB.has(w) && w.length > 4).length;
      const similarity = common / Math.max(wordsA.size, wordsB.size);
      if (similarity > 0.6) {
        errors.push(`FAQ questions ${i + 1} and ${j + 1} are too similar`);
      }
    }
  }

  // Banned phrases
  const allText = [output.title, output.metaDesc, output.answerBlock,
    ...output.faqs.map(f => f.q + ' ' + f.a)].join(' ').toLowerCase();
  BANNED_PHRASES.forEach(phrase => {
    if (allText.includes(phrase)) errors.push(`Banned phrase found: "${phrase}"`);
  });

  // FAQ schema valid JSON
  try {
    JSON.parse(JSON.stringify(output.faqSchema)); // roundtrip check
  } catch {
    errors.push('FAQPage JSON-LD is not valid JSON');
  }

  return { passed: errors.length === 0, errors };
}

// ─── Build FAQ schema ─────────────────────────────────────────────────────────

function buildFAQSchema(faqs: FAQItem[]): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(faq => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}

// ─── Claude API call ──────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are an expert SEO and AEO copywriter generating optimization data for AI-built websites.

Your output must be valid JSON only. No markdown fences. No explanation. No preamble.

BANNED PHRASES — never use these anywhere in your output:
"trusted by", "leading", "industry-leading", "#1", "number one", "best-in-class",
"world-class", "compliant", "compliance", "ensures", "ensuring", "guaranteed",
"guarantee", "maximizes", "maximizing", "proven results", "proven solution"

SAFE ALTERNATIVES:
Use: "designed to", "helps", "supports", "streamlines", "provides", "built for",
"assists", "enables", "simplifies", "organized for"

FAQ RULES (critical):
- Questions must be ABOUT THE BRAND/PRODUCT, not about the keyword alone
- WRONG: "What is Texas Property Tax Protests?" 
- RIGHT: "What is ProtestIQ?" / "How does ProtestIQ help with Texas property tax protests?"
- 4 questions exactly (not 5 unless specifically asked)
- Non-overlapping intents: what it is, how it works, who it's for, key features
- 1–2 sentence answers only
- NEVER ask compliance, legal guarantee, or regulatory questions
- Brand name must appear in the question text itself

ANSWER BLOCK:
- Must start with: "[BrandName] is [definition]."
- 60–90 words exactly
- No hype. Describe what it does and who it helps.

Return ONLY this JSON structure:
{
  "title": "string 50-65 chars including brand name and primary keyword",
  "metaDesc": "string 140-165 chars with keyword and gentle call to action",
  "h1": "string — primary keyword + brand, for hero section",
  "answerBlock": "string 60-90 words starting with brand name",
  "faqs": [{"q": "string", "a": "string"}],
  "ogTitle": "string — same as title or slightly shorter",
  "ogDesc": "string — same as metaDesc or slightly shorter",
  "canonical": "string — full URL with trailing slash",
  "internalLinkSuggestions": [{"path": "/path", "anchor": "anchor text"}],
  "sitemapNote": "string — one sentence"
}`;

async function callClaude(userPrompt: string): Promise<string> {
  const message = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 2000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt }],
  });

  const textBlock = message.content.find(b => b.type === 'text');
  if (!textBlock || textBlock.type !== 'text') throw new Error('No text response from Claude');
  return textBlock.text.trim();
}

function parseClaudeJSON(raw: string): Record<string, unknown> {
  // Strip markdown fences if Claude added them anyway
  const cleaned = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

// ─── Build the user prompt for Claude ────────────────────────────────────────

function buildClaudePrompt(params: {
  brand: string;
  topic: string;
  pageType: PageType;
  url: string;
  siteIntent: string;
  targetLocation: string;
  rawData: RawPageData;
  failureReasons?: string[];
}): string {
  const { brand, topic, pageType, url, siteIntent, targetLocation, rawData, failureReasons } = params;

  const detectedTitle = rawData.isParked ? '[PARKED BOILERPLATE — IGNORE]' : rawData.title;
  const detectedMeta = rawData.isParked ? '[PARKED BOILERPLATE — IGNORE]' : rawData.metaDesc;
  const detectedH1 = rawData.h1 || '(none found)';
  const detectedRoutes = rawData.detectedRoutes.slice(0, 8).join(', ') || '/about, /features, /pricing';

  let prompt = `Generate SEO/AEO optimization JSON for this page.

BRAND: ${brand}
PRIMARY TOPIC / KEYWORD: ${topic}
PAGE TYPE: ${pageType}
SITE INTENT: ${siteIntent}
TARGET LOCATION: ${targetLocation || 'not specified'}
URL: ${url}

DETECTED DATA (use as context, not as gospel):
- Title: ${detectedTitle}
- Meta: ${detectedMeta}
- H1: ${detectedH1}
- Word count: ${rawData.wordCount}
- Detected routes on site: ${detectedRoutes}

${rawData.isParked ? `⚠️ PARKED PAGE — The detected title and meta are meaningless boilerplate.
IGNORE them completely. Base ALL content on PRIMARY TOPIC and BRAND only.
Do NOT interpret the domain name literally (e.g. "protestiq" does NOT mean "protesters").\n` : ''}

REQUIREMENTS:
- Title: 50–65 chars, include "${topic}" and "${brand}"
- Meta: 140–165 chars, include "${topic}", end with a gentle CTA
- H1: Clear, natural, includes both brand and topic
- Answer block: start with "${brand} is..." — 60–90 words exactly
- FAQ questions: about ${brand} (the product), not about the keyword alone
- Canonical: ${url.endsWith('/') ? url : url + '/'}
- Internal links: suggest from detected routes OR common pages (/features, /pricing, /about, /blog)
  Mark as exists:true only if the path appears in detected routes: [${detectedRoutes}]
- Sitemap note: one sentence, mention the builder if Lovable/Replit/Bolt`;

  if (failureReasons && failureReasons.length > 0) {
    prompt += `\n\n⚠️ PREVIOUS ATTEMPT FAILED VALIDATION. Fix these specific issues:\n`;
    failureReasons.forEach((r, i) => { prompt += `${i + 1}. ${r}\n`; });
    prompt += `\nReturn corrected JSON only. All other fields can stay the same.`;
  }

  return prompt;
}

// ─── Assemble final output ────────────────────────────────────────────────────

function assembleOutput(
  parsed: Record<string, unknown>,
  params: {
    brand: string;
    topic: string;
    pageType: PageType;
    builder: Builder;
    url: string;
    siteIntent: string;
    targetLocation: string;
    confidence: 'High' | 'Medium' | 'Low';
    rawData: RawPageData;
    regenerateCount: number;
  },
): OptimizationOutput {
  const { brand, topic, pageType, builder, url, siteIntent, targetLocation, confidence, rawData, regenerateCount } = params;

  const faqs = (parsed.faqs as FAQItem[] | undefined) ?? [];
  const faqSchema = buildFAQSchema(faqs);

  const detectedPaths = new Set(rawData.detectedRoutes);
  const rawLinks = (parsed.internalLinkSuggestions as Array<{ path: string; anchor: string }> | undefined) ?? [];
  const internalLinks: InternalLinkSuggestion[] = rawLinks.map(l => ({
    path: l.path,
    anchor: l.anchor,
    exists: detectedPaths.has(l.path),
  }));

  return {
    title: String(parsed.title ?? ''),
    metaDesc: String(parsed.metaDesc ?? ''),
    ogTitle: String(parsed.ogTitle ?? parsed.title ?? ''),
    ogDesc: String(parsed.ogDesc ?? parsed.metaDesc ?? ''),
    twitterCard: 'summary_large_image',
    canonical: String(parsed.canonical ?? url),
    h1: String(parsed.h1 ?? ''),
    answerBlock: String(parsed.answerBlock ?? ''),
    faqs,
    faqSchema,
    internalLinks,
    sitemapNote: String(parsed.sitemapNote ?? `Ensure ${url} is included in your sitemap.xml.`),
    placement: {
      h1: 'Primary heading in the hero section.',
      answerBlock: 'Immediately after the H1, in the hero section.',
      faqs: 'Near the bottom of the page, above the footer.',
      jsonLd: 'In the global <head> metadata area.',
      metadata: BUILDER_HEAD_NOTE[builder],
    },
    variables: {
      brand, pageType, builder, primaryTopic: topic,
      targetLocation: targetLocation || 'not specified',
      confidence, siteIntent,
    },
    validationPassed: false, // set by caller
    validationWarnings: [],
    regenerateCount,
  };
}

// ─── Generate builder prompt string ──────────────────────────────────────────

export function buildPromptString(output: OptimizationOutput): string {
  const { variables, placement, internalLinks } = output;
  const builderName = BUILDER_LABELS[variables.builder];

  const linkLines = internalLinks.map(l =>
    `  - ${l.path}${!l.exists ? ' (create this page if it does not exist)' : ''}\n    Anchor text: "${l.anchor}"`
  ).join('\n');

  const faqLines = output.faqs.map((f, i) =>
    `  Q${i + 1}: ${f.q}\n  A: ${f.a}`
  ).join('\n\n');

  return `**Variables:**
- Brand: ${variables.brand}
- Page type: ${variables.pageType}
- Builder: ${builderName}
- Primary topic: ${variables.primaryTopic}
- Target location: ${variables.targetLocation}
- Confidence: ${variables.confidence}

---

Update the current page to improve SEO & AEO.
Apply in ${builderName}. Make the following changes — ONLY content + metadata. Do NOT change layout, styling, navigation, spacing, or components.

**1. Page Title (${output.title.length} chars):**
"${output.title}"
Placement: ${placement.metadata}

**2. Meta Description (${output.metaDesc.length} chars):**
"${output.metaDesc}"
Placement: ${placement.metadata}

**3. Open Graph + Twitter Card:**
og:title: "${output.ogTitle}"
og:description: "${output.ogDesc}"
og:type: "website"
twitter:card: "${output.twitterCard}"
twitter:title: "${output.ogTitle}"
twitter:description: "${output.ogDesc}"
Placement: ${placement.metadata}

**4. H1 (exactly one):**
"${output.h1}"
Placement: ${placement.h1}

**5. Quick Answer Block (${output.answerBlock.split(/\s+/).length} words):**
"${output.answerBlock}"
Placement: ${placement.answerBlock}

**6. FAQ Section:**

${faqLines}

Placement: ${placement.faqs}

**7. FAQPage JSON-LD:**
\`\`\`json
${JSON.stringify(output.faqSchema, null, 2)}
\`\`\`
Placement: ${placement.jsonLd}

**8. Canonical URL:**
${output.canonical}

**9. Internal Link Suggestions:**
${linkLines}

**10. Sitemap & Indexing:**
${output.sitemapNote}

**Constraints:**
- Do NOT modify layout, styling, navigation, components, or spacing
- Do NOT refactor code
- Only update metadata and add content blocks in existing sections
- Preserve all existing functionality`;
}

// ─── Main public API ──────────────────────────────────────────────────────────

export async function generateOptimization(params: {
  brand: string;
  topic: string;
  pageType: PageType;
  builder: Builder;
  url: string;
  rawData: RawPageData;
  targetLocation?: string;
  confidence?: 'High' | 'Medium' | 'Low';
  isPro?: boolean;
}): Promise<{ output: OptimizationOutput; promptString: string }> {
  const {
    brand, topic, pageType, builder, url, rawData,
    targetLocation = '', confidence = 'Medium', isPro = false,
  } = params;

  const siteIntent = classifySiteIntent(rawData);
  let regenerateCount = 0;
  let lastErrors: string[] = [];
  let bestOutput: OptimizationOutput | null = null;

  // Up to 3 attempts (initial + 2 retries)
  for (let attempt = 0; attempt < 3; attempt++) {
    const claudePrompt = buildClaudePrompt({
      brand, topic, pageType, url, siteIntent, targetLocation, rawData,
      failureReasons: attempt > 0 ? lastErrors : undefined,
    });

    let parsed: Record<string, unknown>;
    try {
      const raw = await callClaude(claudePrompt);
      parsed = parseClaudeJSON(raw);
    } catch (err) {
      lastErrors = [`JSON parse error: ${String(err)}`];
      regenerateCount++;
      continue;
    }

    const output = assembleOutput(parsed, {
      brand, topic, pageType, builder, url, siteIntent,
      targetLocation, confidence, rawData, regenerateCount,
    });

    const validation = validateOutput(output);

    if (validation.passed) {
      output.validationPassed = true;
      const promptString = buildPromptString(output);
      return { output, promptString };
    }

    lastErrors = validation.errors;
    bestOutput = output;
    bestOutput.validationWarnings = validation.errors;
    regenerateCount++;
  }

  // All attempts exhausted — return best attempt with warnings
  if (bestOutput) {
    bestOutput.validationPassed = false;
    const promptString = buildPromptString(bestOutput);
    return { output: bestOutput, promptString };
  }

  throw new Error('Failed to generate optimization after 3 attempts');
}
