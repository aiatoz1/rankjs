# RankJS — Core Engine

SEO, AEO & GEO optimizer for AI-built websites (Lovable, Replit, Bolt, Cursor).

## What's in this repo (core engine files)

```
lib/
  types.ts          — All TypeScript types, plan limits, interfaces
  audit-engine.ts   — Page fetching, SPA detection, Jina fallback, scoring (100 pts)
  fix-prompts.ts    — Claude API call, validation gate (3 attempts), builder prompt output
  usage.ts          — Credit enforcement, cache check, monthly reset
  prisma.ts         — Prisma client singleton

app/api/
  audit/route.ts         — POST: run audit, GET: list audits
  audit/verify/route.ts  — POST: re-audit for before/after comparison
  fix/route.ts           — POST: generate optimization (with cache + topic lock)
  stripe/webhook/route.ts — Stripe subscription event handler

prisma/
  schema.prisma     — Full database schema

scripts/
  seed.ts           — Admin user seed
```

## Setup

### 1. Clone and install

```bash
git clone <your-repo>
cd rankjs
npm install
```

### 2. Environment variables

Create `.env.local`:

```env
# Database (Supabase)
DATABASE_URL="postgresql://..."
DIRECT_URL="postgresql://..."

# NextAuth
NEXTAUTH_SECRET="generate-with-openssl-rand-base64-32"
NEXTAUTH_URL="http://localhost:3000"

# Anthropic
ANTHROPIC_API_KEY="sk-ant-..."

# Stripe
STRIPE_SECRET_KEY="sk_live_..."
STRIPE_WEBHOOK_SECRET="whsec_..."
STRIPE_STANDARD_PRICE_ID="price_..."
STRIPE_PRO_PRICE_ID="price_..."
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY="pk_live_..."
```

### 3. Database

```bash
npm run db:generate
npm run db:push
npm run db:seed
```

### 4. Run locally

```bash
npm run dev
```

---

## Scoring system (100 points)

| Category | Points | Key checks |
|---|---|---|
| Basic SEO | 40 | Title (50–65 chars), meta (140–165 chars), H1, canonical, OG tags |
| Content | 20 | 300+ words, 2+ H2s, quick answer block, alt text |
| Links | 15 | 2+ internal, 1+ outbound, dofollow, descriptive anchors |
| Schema & AEO | 25 | JSON-LD, FAQPage, Organization, Twitter Card, AI signals |
| GEO (Pro) | bonus | Entity clarity, author/date, unique data, citation structure |

---

## Optimization pipeline

1. **Topic lock check** — if page is parked/thin and no topic provided → block, no credit charged
2. **Cache check** — 24h cache keyed on `userId + url + topic + pageType`
3. **Claude generation** — structured JSON prompt with banned phrase list
4. **Validation gate** — checks title length, meta length, answer block words, FAQ quality, banned phrases
5. **Retry** — if validation fails, sends failure reasons back to Claude (max 2 retries)
6. **Credit deduction** — only after successful generation

---

## Plan limits

| Plan | Credits/mo | Batch | GEO | Domain settings | History |
|---|---|---|---|---|---|
| Trial | 1 | — | — | — | — |
| Standard ($19) | 50 | — | — | — | — |
| Pro ($49) | 150 | 10 URLs | ✓ | ✓ | ✓ |
| Admin | unlimited | ✓ | ✓ | ✓ | ✓ |

---

## Giving to Lovable for UI

Once you have these core files in GitHub, give Lovable this focused prompt:

> "I have a Next.js 14 app called RankJS with working API routes at /api/audit, /api/fix, and /api/audit/verify. The full TypeScript types are in lib/types.ts. Build the UI dashboard including:
> - Marketing homepage (rankjs.com)
> - /dashboard with audit list, usage counter, new audit button
> - /audit/new form (URL, builder select, page type, topic, brand)
> - /audit/[id] results page with score ring, category bars, checks tab, optimize tab (with topic lock UI), verify tab
> - /pricing page (Trial / Standard $19 / Pro $49)
> - /domain-settings page (Pro only)
> Use Tailwind CSS. Brand color: #0083b8. Match the visual style of rankjs.com."

---

## Admin account

After seeding: `sales@aiatoz.com` / `Mavericks77!`
Role: admin — unlimited credits, all Pro features.
