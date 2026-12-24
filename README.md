# TriEduOS

**TriEduOS** is an all-in-one, AI-native K12 (小初高: Elementary, Middle, and High School) Education OS unifying school workflows for **Teachers**, **Students**, and **Parents**, engineered for **Cloudflare Workers + D1 + R2 + Workers AI** and deployed to **`297782.xyz`**.

---

## Architecture Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                       React 19 + TypeScript + Tailwind CSS              │
│   Unified K12 Shell (Teacher / Student / Parent) · Full zh-CN / en i18n │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ /api/*
┌───────────────────────────────────▼─────────────────────────────────────┐
│                    Cloudflare Worker (Hono API + Static Assets)         │
│                                                                         │
│  ├── Multi-Provider AI Engine (/api/ai/providers, /api/ai/chat)         │
│  │     ├── Cloudflare Workers AI (env.AI)                               │
│  │     ├── OpenAI (OPENAI_API_KEY)                                      │
│  │     ├── Google Gemini (GEMINI_API_KEY)                               │
│  │     ├── Anthropic Claude (ANTHROPIC_API_KEY)                         │
│  │     └── Safe Local/Dev Fallback (mock)                               │
│  ├── Core K12 Data Layer (Cloudflare D1 / SQLite + Migrations)          │
│  │     schools · grades_classes · users · role_profiles                 │
│  │     parent_student_links · subjects_courses · assignments            │
│  │     submissions · attendance_records · announcements                 │
│  │     home_school_messages · ai_sessions · ai_usage_logs               │
│  └── Object Storage Service (Cloudflare R2)                             │
│        schools/{schoolId}/{homework|lesson-materials|avatars}/...       │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Key Capabilities (Phase 0 Foundation)

1. **Unified K12 Application Shell**:
   - **Teacher Workspace**: Overview, AI Lesson Prep Copilot + R2 Courseware Library, K12 Classes & Attendance, Assignments & Grading, and Class Admin / Announcements.
   - **Student Workspace**: Daily Schedule & Overview, Homework & Feedback, Socratic AI Tutor, and Learning Progress.
   - **Parent Workspace**: Child Progress Insights, Attendance & School Notices, Home-School Communication, and AI Home Support Advisor.
2. **Full i18n from Day One (`zh-CN` & `en`)**:
   - All navigation, role labels, status badges, and copy live in typed dictionaries (`src/client/i18n/dictionaries/`), with `localStorage` persistence and automated key-parity tests.
3. **Configurable Multi-Provider AI Engine**:
   - Provider abstraction & registry (`src/worker/ai/`) supporting Cloudflare Workers AI, OpenAI, Google Gemini, and Anthropic Claude, with health/capability reporting and safe local fallback when API keys are omitted.
4. **D1 K12 Data Model & R2 Storage Layer**:
   - SQL migrations in `migrations/` plus typed repository (`src/worker/db/repository.ts`), programmatic seed helper (`src/worker/db/seed.ts`), and R2 storage service (`src/worker/storage/r2.ts`).

---

## Local Development

### 1. Prerequisites
- Node.js 22+
- npm 10+

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Local Environment Variables (Optional)
```bash
cp .dev.vars.example .dev.vars
cp .env.example .env.local
```
External AI keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`) are optional. When omitted, TriEduOS safely falls back to the built-in K12 dev AI provider.

### 4. Apply Local D1 Migrations & Seed Data
```bash
npm run db:migrate:local
```

### 5. Run Local Dev Server
Run both Vite (HMR frontend on `:5173`) and Wrangler (Workers API + local D1/R2 on `:8787`):
```bash
npm run dev
```
Or preview the full production bundle served directly by Cloudflare Workers:
```bash
npm run preview
```

---

## Verification & Quality Checks

```bash
npm run lint        # ESLint across src/ and tests/
npm run typecheck   # Strict TypeScript checks (client, worker, tests)
npm test            # Vitest unit, API, i18n parity, R2, and SQLite schema tests
npm run build       # Production Vite client build + Wrangler Worker dry-run bundle
```

---

## Deployment to Cloudflare (`297782.xyz`)

### Automatic Deployment via GitHub Actions (Recommended)

Pushes to `main` (or manual `workflow_dispatch` runs) trigger `.github/workflows/deploy.yml`, which automatically:

1. Runs full quality gates: `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`.
2. Ensures the Cloudflare D1 database (`trieduos-db`) and R2 bucket (`trieduos-storage`) exist idempotently.
3. Resolves the live `database_id` for `trieduos-db` via `wrangler d1 list --json` and patches `wrangler.jsonc` at deploy time if it still contains the placeholder ID.
4. Applies remote D1 migrations (`npx wrangler d1 migrations apply trieduos-db --remote`).
5. Deploys the Cloudflare Worker and static frontend assets (`npx wrangler deploy`) to `297782.xyz` and `www.297782.xyz`.

**Required GitHub Actions Secrets:**
- `CLOUDFLARE_API_TOKEN`: Cloudflare API token with Workers Scripts, D1, R2, and Zone/Custom Domain permissions.
- `CLOUDFLARE_ACCOUNT_ID`: Target Cloudflare Account ID.

> **Tip:** External LLM API keys (OpenAI, Google Gemini, Anthropic Claude, or Custom OpenAI-compatible gateways) can be configured directly in the **AI Provider Settings** modal in the web UI without setting Wrangler secrets manually.

### Manual Deployment

1. Authenticate Wrangler:
   ```bash
   npx wrangler login
   ```
2. Provision Cloudflare D1 database and R2 bucket:
   ```bash
   npx wrangler d1 create trieduos-db
   npx wrangler r2 bucket create trieduos-storage
   ```
   Update `database_id` in `wrangler.jsonc` with the ID returned by `wrangler d1 create`.
3. Apply remote D1 migrations:
   ```bash
   npm run db:migrate:remote
   ```
4. (Optional) Configure server-side external AI provider secrets:
   ```bash
   npx wrangler secret put OPENAI_API_KEY
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put ANTHROPIC_API_KEY
   ```
5. Deploy to `297782.xyz`:
   ```bash
   npm run deploy
   ```
   `wrangler.jsonc` is preconfigured with custom domain routes for `297782.xyz` and `www.297782.xyz`.
