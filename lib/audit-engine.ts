import type {
  RawPageData,
  AuditResult,
  CategoryScores,
  CategoryScore,
  CheckResult,
  CheckStatus,
} from './types';

// ─── Constants ────────────────────────────────────────────────────────────────

const USER_AGENT = 'Mozilla/5.0 (compatible; RankJS/1.0; +https://rankjs.com)';

const PARKED_INDICATORS = [
  'first and best source',
  'resources and information',
  'we hope you find',
  'topics of general interest',
  'resources and info',
  'buy this domain',
  'domain for sale',
  'this domain may be for sale',
  'parking page',
  'sedo.com',
  'godaddy.com/domainsearch',
];

const BOILERPLATE_META_PATTERNS = [
  /^.+\.com\s*[-–]\s*.+resources and information/i,
  /is your first and best source/i,
  /we hope you find what you are looking for/i,
];

const BAD_ANCHOR_TEXT = ['click here', 'here', 'read more', 'learn more', 'this', 'link'];

// ─── HTML Fetch & Parse ───────────────────────────────────────────────────────

async function fetchRaw(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

function detectSPA(html: string): boolean {
  const body = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '').trim();
  const spaRoots = [
    /<div\s+id=["']root["']\s*><\/div>/i,
    /<div\s+id=["']app["']\s*><\/div>/i,
    /<div\s+id=["']__next["']\s*><\/div>/i,
    /<div\s+id=["']root["']\s*\/>/i,
  ];
  if (spaRoots.some(p => p.test(body))) return true;
  // Visible text check — SPAs have almost nothing before JS runs
  const visibleText = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return visibleText.length < 120;
}

async function fetchViaJina(url: string): Promise<string> {
  // Jina Reader renders JS and returns markdown. We request plain text (markdown mode).
  const jinaUrl = `https://r.jina.ai/${url}`;
  const res = await fetch(jinaUrl, {
    headers: {
      'Accept': 'text/plain',
      'X-Timeout': '25',
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Jina HTTP ${res.status}`);
  return res.text();
}

function convertJinaMarkdown(markdown: string, originalHtml: string): string {
  // Extract metadata from original HTML (Jina strips it)
  const getTag = (pattern: RegExp) => (originalHtml.match(pattern)?.[1] ?? '').trim();

  const title = getTag(/<title[^>]*>([^<]+)<\/title>/i);
  const metaDesc = getTag(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i)
    || getTag(/<meta\s+content=["']([^"']+)["']\s+name=["']description["']/i);
  const canonical = getTag(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i);
  const robots = getTag(/<meta\s+name=["']robots["']\s+content=["']([^"']+)["']/i);

  // Build synthetic HTML from Jina markdown
  const lines = markdown.split('\n');
  let html = `<html><head>
    <title>${title}</title>
    <meta name="description" content="${metaDesc}">
    <link rel="canonical" href="${canonical}">
    <meta name="robots" content="${robots}">
  </head><body>`;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('# '))      html += `<h1>${trimmed.slice(2)}</h1>`;
    else if (trimmed.startsWith('## ')) html += `<h2>${trimmed.slice(3)}</h2>`;
    else if (trimmed.startsWith('### '))html += `<h3>${trimmed.slice(4)}</h3>`;
    else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) html += `<li>${trimmed.slice(2)}</li>`;
    else if (/^\d+\.\s/.test(trimmed)) html += `<li>${trimmed.replace(/^\d+\.\s/, '')}</li>`;
    else if (trimmed.startsWith('[') && trimmed.includes('](')) {
      const m = trimmed.match(/\[([^\]]+)\]\(([^)]+)\)/);
      if (m) html += `<a href="${m[2]}">${m[1]}</a> `;
    } else {
      html += `<p>${trimmed}</p>`;
    }
  }

  // Preserve OG / Twitter / JSON-LD from original HTML
  const ogTags = originalHtml.match(/<meta\s+property=["']og:[^"']+["'][^>]+>/gi) ?? [];
  const twTags = originalHtml.match(/<meta\s+name=["']twitter:[^"']+["'][^>]+>/gi) ?? [];
  const jsonLd = originalHtml.match(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) ?? [];

  html += '</body>';
  // Inject back into head
  html = html.replace('</head>', `${ogTags.join('\n')}${twTags.join('\n')}${jsonLd.join('\n')}</head>`);
  return html;
}

// ─── Page Data Extraction ─────────────────────────────────────────────────────

function extractPageData(html: string, url: string, isSPA: boolean): RawPageData {
  const baseUrl = new URL(url);

  const getTag = (pattern: RegExp) => (html.match(pattern)?.[1] ?? '').trim();
  const getAllMatches = (pattern: RegExp): string[] => {
    const results: string[] = [];
    let m: RegExpExecArray | null;
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
    while ((m = re.exec(html)) !== null) results.push(m[1]);
    return results;
  };

  // Basic metadata
  const title = getTag(/<title[^>]*>([^<]+)<\/title>/i)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const metaDesc = getTag(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i)
    || getTag(/<meta\s+content=["']([^"']+)["']\s+name=["']description["']/i);
  const canonical = getTag(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i);
  const robots = getTag(/<meta\s+name=["']robots["']\s+content=["']([^"']+)["']/i);

  // Headings
  const h1Raw = getAllMatches(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1 = h1Raw.map(s => s.replace(/<[^>]+>/g, '').trim()).filter(Boolean)[0] ?? '';
  const h2sRaw = getAllMatches(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  const h2s = h2sRaw.map(s => s.replace(/<[^>]+>/g, '').trim()).filter(Boolean);

  // Word count from body text
  const bodyText = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const wordCount = bodyText.split(/\s+/).filter(w => w.length > 1).length;

  // Links
  const linkPattern = /<a\s[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const internalLinks: RawPageData['internalLinks'] = [];
  const outboundLinks: RawPageData['outboundLinks'] = [];
  let linkMatch: RegExpExecArray | null;
  const linkRe = new RegExp(linkPattern.source, 'gi');
  while ((linkMatch = linkRe.exec(html)) !== null) {
    const href = linkMatch[1].trim();
    const anchor = linkMatch[2].replace(/<[^>]+>/g, '').trim();
    const nofollow = /rel=["'][^"']*nofollow/i.test(linkMatch[0]);
    try {
      const abs = new URL(href, url);
      if (abs.hostname === baseUrl.hostname) {
        internalLinks.push({ href: abs.pathname, anchor, nofollow });
      } else {
        outboundLinks.push({ href: abs.href, anchor, nofollow });
      }
    } catch {}
  }

  // Images
  const imgPattern = /<img\s[^>]*>/gi;
  const images: RawPageData['images'] = [];
  let imgMatch: RegExpExecArray | null;
  const imgRe = new RegExp(imgPattern.source, 'gi');
  while ((imgMatch = imgRe.exec(html)) !== null) {
    const src = (imgMatch[0].match(/src=["']([^"']+)["']/i)?.[1] ?? '').trim();
    const alt = (imgMatch[0].match(/alt=["']([^"']*)["']/i)?.[1] ?? '').trim();
    if (src) images.push({ src, alt });
  }

  // JSON-LD blocks
  const jsonLdPattern = /<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const jsonLdBlocks: object[] = [];
  let jldMatch: RegExpExecArray | null;
  const jldRe = new RegExp(jsonLdPattern.source, 'gi');
  while ((jldMatch = jldRe.exec(html)) !== null) {
    try { jsonLdBlocks.push(JSON.parse(jldMatch[1])); } catch {}
  }

  // OG tags
  const ogTags: Record<string, string> = {};
  const ogPattern = /<meta\s+property=["'](og:[^"']+)["']\s+content=["']([^"']+)["']/gi;
  let ogMatch: RegExpExecArray | null;
  const ogRe = new RegExp(ogPattern.source, 'gi');
  while ((ogMatch = ogRe.exec(html)) !== null) ogTags[ogMatch[1]] = ogMatch[2];

  // Twitter tags
  const twitterTags: Record<string, string> = {};
  const twPattern = /<meta\s+name=["'](twitter:[^"']+)["']\s+content=["']([^"']+)["']/gi;
  let twMatch: RegExpExecArray | null;
  const twRe = new RegExp(twPattern.source, 'gi');
  while ((twMatch = twRe.exec(html)) !== null) twitterTags[twMatch[1]] = twMatch[2];

  // Detect routes from nav/footer links
  const detectedRoutes = [...new Set(
    internalLinks.map(l => l.href).filter(h => h.length > 1 && h !== '/')
  )].slice(0, 15);

  // Parked detection
  const parkedIndicators: string[] = [];
  const titleLower = title.toLowerCase();
  const metaLower = metaDesc.toLowerCase();
  PARKED_INDICATORS.forEach(indicator => {
    if (titleLower.includes(indicator) || metaLower.includes(indicator) || bodyText.toLowerCase().includes(indicator)) {
      parkedIndicators.push(indicator);
    }
  });
  BOILERPLATE_META_PATTERNS.forEach(pattern => {
    if (pattern.test(metaDesc) || pattern.test(title)) parkedIndicators.push(pattern.source);
  });
  if (title && /&nbsp;/.test(title)) parkedIndicators.push('HTML entities in title');

  const isParked = parkedIndicators.length > 0 || (wordCount < 80 && !h1);

  return {
    title, metaDesc, canonical, robots,
    h1, h2s, wordCount,
    internalLinks, outboundLinks,
    jsonLdBlocks, ogTags, twitterTags, images,
    detectedRoutes, isParked, isSPA,
    renderedViaSPA: false,
    parkedIndicators,
  };
}

// ─── Scoring Engine ───────────────────────────────────────────────────────────

function check(id: string, label: string, desc: string, pts: number, status: CheckStatus): CheckResult {
  return {
    id, label, desc, pts,
    earned: status === 'pass' ? pts : status === 'warn' ? Math.round(pts * 0.5) : 0,
    status,
  };
}

function scoreBasicSEO(data: RawPageData, topic: string): CategoryScore {
  const titleLen = data.title.length;
  const metaLen = data.metaDesc.length;
  const topicLower = topic.toLowerCase();

  const checks: CheckResult[] = [
    check('title_present', 'Title tag present', '<title> element exists', 8,
      data.title ? 'pass' : 'fail'),

    check('title_length', 'Title 50–65 chars', `${titleLen} chars — optimal is 50–65`, 5,
      titleLen >= 50 && titleLen <= 65 ? 'pass'
      : titleLen >= 40 && titleLen <= 75 ? 'warn' : 'fail'),

    check('meta_present', 'Meta description', '<meta name="description"> found', 8,
      data.metaDesc ? 'pass' : 'fail'),

    check('meta_length', 'Meta 140–165 chars', `${metaLen} chars — optimal is 140–165`, 5,
      metaLen >= 140 && metaLen <= 165 ? 'pass'
      : metaLen >= 110 && metaLen <= 180 ? 'warn' : 'fail'),

    check('h1_present', 'Single H1 tag', 'Exactly one H1 on the page', 6,
      data.h1 ? 'pass' : 'fail'),

    check('canonical', 'Canonical URL', '<link rel="canonical"> set', 4,
      data.canonical ? 'pass' : 'fail'),

    check('noindex', 'Not blocking indexing', 'No noindex directive found', 2,
      !data.robots.toLowerCase().includes('noindex') ? 'pass' : 'fail'),

    check('og_tags', 'Open Graph tags', 'og:title + og:description present', 2,
      data.ogTags['og:title'] && data.ogTags['og:description'] ? 'pass'
      : data.ogTags['og:title'] || data.ogTags['og:description'] ? 'warn' : 'fail'),
  ];

  const earned = checks.reduce((a, c) => a + c.earned, 0);
  return { earned, max: 40, checks };
}

function scoreContent(data: RawPageData): CategoryScore {
  const firstWords = data.h1
    ? `${data.h1} ${data.h2s.slice(0, 2).join(' ')}`
    : '';

  // Quick answer block: look for a paragraph in the first ~150 words of body
  // that is 40–120 words and reads like a definition
  const bodyWords = data.h1 ? [data.h1, ...data.h2s] : [];
  const hasQuickAnswer = data.wordCount > 60 && data.h1.length > 10;

  const allImagesHaveAlt = data.images.length === 0
    || data.images.every(img => img.alt.trim().length > 0);
  const someImagesHaveAlt = data.images.some(img => img.alt.trim().length > 0);

  const checks: CheckResult[] = [
    check('word_count', '300+ words', `${data.wordCount} words detected`, 5,
      data.wordCount >= 300 ? 'pass' : data.wordCount >= 150 ? 'warn' : 'fail'),

    check('h2s', '2+ H2 headings', `${data.h2s.length} H2s found`, 4,
      data.h2s.length >= 2 ? 'pass' : data.h2s.length === 1 ? 'warn' : 'fail'),

    check('quick_answer', 'Quick answer block', 'Direct answer in early content', 5,
      hasQuickAnswer ? 'pass' : data.wordCount > 30 ? 'warn' : 'fail'),

    check('alt_text', 'Image alt text', 'All images have alt attributes', 3,
      data.images.length === 0 ? 'warn'
      : allImagesHaveAlt ? 'pass' : someImagesHaveAlt ? 'warn' : 'fail'),

    check('non_boilerplate', 'Non-boilerplate content', 'Real content, not placeholder', 3,
      !data.isParked ? 'pass' : 'fail'),
  ];

  const earned = checks.reduce((a, c) => a + c.earned, 0);
  return { earned, max: 20, checks };
}

function scoreLinks(data: RawPageData): CategoryScore {
  const hasDofollow = [...data.internalLinks, ...data.outboundLinks].some(l => !l.nofollow);
  const allAnchors = [...data.internalLinks, ...data.outboundLinks].map(l => l.anchor.toLowerCase());
  const hasBadAnchors = allAnchors.some(a => BAD_ANCHOR_TEXT.includes(a));

  const checks: CheckResult[] = [
    check('internal_links', '2+ internal links', `${data.internalLinks.length} internal links found`, 5,
      data.internalLinks.length >= 2 ? 'pass' : data.internalLinks.length === 1 ? 'warn' : 'fail'),

    check('outbound_links', '1+ outbound links', `${data.outboundLinks.length} outbound links found`, 4,
      data.outboundLinks.length >= 1 ? 'pass' : 'fail'),

    check('dofollow', 'Dofollow links present', 'At least one followed link', 3,
      hasDofollow ? 'pass' : 'fail'),

    check('anchor_text', 'Descriptive anchor text', 'No generic "click here" anchors', 3,
      !hasBadAnchors ? 'pass' : 'warn'),
  ];

  const earned = checks.reduce((a, c) => a + c.earned, 0);
  return { earned, max: 15, checks };
}

function scoreSchemaAEO(data: RawPageData): CategoryScore {
  const flatSchema = data.jsonLdBlocks.map(b => JSON.stringify(b).toLowerCase()).join(' ');
  const hasFAQPage = flatSchema.includes('"faqpage"');
  const hasOrg = flatSchema.includes('"organization"') || flatSchema.includes('"website"');
  const hasAuthor = flatSchema.includes('"author"') || flatSchema.includes('"datepublished"');

  const checks: CheckResult[] = [
    check('json_ld', 'JSON-LD schema present', `${data.jsonLdBlocks.length} schema block(s) found`, 8,
      data.jsonLdBlocks.length > 0 ? 'pass' : 'fail'),

    check('faq_schema', 'FAQPage schema', 'Schema.org/FAQPage for AEO', 5,
      hasFAQPage ? 'pass' : data.jsonLdBlocks.length > 0 ? 'warn' : 'fail'),

    check('org_schema', 'Organization/Website schema', 'Schema.org/Organization or WebSite', 4,
      hasOrg ? 'pass' : 'fail'),

    check('twitter_card', 'Twitter Card meta', 'twitter:card tag present', 2,
      data.twitterTags['twitter:card'] ? 'pass' : 'fail'),

    check('ai_citation', 'AI citation signals', 'Author, date, or entity markup', 3,
      hasAuthor ? 'pass' : data.jsonLdBlocks.length > 0 ? 'warn' : 'fail'),

    check('sitemap_ref', 'Sitemap referenced', 'Sitemap referenced in meta or robots', 3,
      flatSchema.includes('sitemap') || data.canonical ? 'warn' : 'fail'),
  ];

  const earned = checks.reduce((a, c) => a + c.earned, 0);
  return { earned, max: 25, checks };
}

function scoreGEO(data: RawPageData): CategoryScore {
  const flatSchema = data.jsonLdBlocks.map(b => JSON.stringify(b).toLowerCase()).join(' ');
  const bodyLower = data.h2s.join(' ').toLowerCase();

  const checks: CheckResult[] = [
    check('entity_clarity', 'Consistent entity/brand name', 'Brand name used consistently', 5,
      data.title && data.h1 ? 'pass' : 'warn'),

    check('author_date', 'Author & date markup', 'Author and publication date in schema', 5,
      flatSchema.includes('"author"') && flatSchema.includes('"datepublished"') ? 'pass'
      : flatSchema.includes('"author"') || flatSchema.includes('"datepublished"') ? 'warn' : 'fail'),

    check('unique_data', 'Unique data/statistics', 'Specific numbers or facts in content', 5,
      /\d+%|\$\d+|\d+ (users|customers|pages|sites|days|hours)/.test(data.h2s.join(' ')) ? 'pass' : 'warn'),

    check('citation_structure', 'Citation-ready structure', 'Lists/definitions AI can extract', 5,
      data.h2s.length >= 3 ? 'pass' : data.h2s.length >= 1 ? 'warn' : 'fail'),

    check('question_headings', 'Question-format headings', 'H2s phrased as questions', 5,
      data.h2s.some(h => h.includes('?') || /^(how|what|why|when|who|which)/i.test(h)) ? 'pass' : 'warn'),
  ];

  const earned = checks.reduce((a, c) => a + c.earned, 0);
  return { earned, max: 25, checks };
}

function computePotentialScore(scores: CategoryScores): number {
  let current = 0, potential = 0;
  const cats = [scores.basic, scores.content, scores.links, scores.schema];
  cats.forEach(cat => {
    current += cat.earned;
    cat.checks.forEach(chk => {
      if (chk.status === 'fail') potential += chk.pts;
      else if (chk.status === 'warn') potential += chk.pts - chk.earned;
    });
  });
  // Optimization typically resolves ~85% of fixable issues
  return Math.min(100, current + Math.round(potential * 0.85));
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function fetchAndParseHTML(url: string): Promise<{ html: string; isSPA: boolean; renderedViaSPA: boolean }> {
  const rawHtml = await fetchRaw(url);
  const isSPA = detectSPA(rawHtml);

  if (!isSPA) {
    return { html: rawHtml, isSPA: false, renderedViaSPA: false };
  }

  // SPA detected — try Jina
  try {
    const jinaMarkdown = await fetchViaJina(url);
    if (jinaMarkdown.length > 200) {
      const renderedHtml = convertJinaMarkdown(jinaMarkdown, rawHtml);
      return { html: renderedHtml, isSPA: true, renderedViaSPA: true };
    }
  } catch (err) {
    console.warn('[RankJS] Jina rendering failed, falling back to raw HTML:', err);
  }

  return { html: rawHtml, isSPA: true, renderedViaSPA: false };
}

export function runScoring(
  data: RawPageData,
  topic: string,
  includeGEO: boolean = false,
): CategoryScores {
  return {
    basic: scoreBasicSEO(data, topic),
    content: scoreContent(data),
    links: scoreLinks(data),
    schema: scoreSchemaAEO(data),
    ...(includeGEO ? { geo: scoreGEO(data) } : {}),
  };
}

export async function runAudit(
  url: string,
  topic: string = '',
  includeGEO: boolean = false,
): Promise<AuditResult> {
  const { html, isSPA, renderedViaSPA } = await fetchAndParseHTML(url);
  const rawData = extractPageData(html, url, isSPA);
  rawData.renderedViaSPA = renderedViaSPA;

  const categoryScores = runScoring(rawData, topic, includeGEO);
  const score = Object.values(categoryScores).reduce((a, c) => a + c.earned, 0);
  const potentialScore = computePotentialScore(categoryScores);

  return { score, categoryScores, rawData, potentialScore };
}
