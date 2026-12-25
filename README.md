# TriEduOS

**TriEduOS** is an all-in-one, AI-native K12 (小初高: Elementary, Middle, and High School) Education OS unifying school workflows for **Teachers**, **Students**, and **Parents**, built on a **React 19 + Vite frontend** and **Go + Gin + PostgreSQL 16** bare-metal architecture, deployed to **`eduos.297782.xyz`**.

---

## Architecture Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                       React 19 + Vite + Tailwind CSS                    │
│   Unified K12 Shell (Teacher / Student / Parent) · Full zh-CN / en i18n │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ /api/*
┌───────────────────────────────────▼─────────────────────────────────────┐
│                    Go + Gin API Server + Static Assets                  │
│                                                                         │
│  ├── Multi-Provider AI Engine (/api/ai/providers, /api/ai/chat)         │
│  │     ├── OpenAI (OPENAI_API_KEY)                                      │
│  │     ├── Google Gemini (GEMINI_API_KEY)                               │
│  │     ├── Anthropic Claude (ANTHROPIC_API_KEY)                         │
│  │     ├── Custom OpenAI-Compatible Endpoints                           │
│  │     └── Safe Local/Dev Fallback (mock)                               │
│  ├── Core K12 Data Layer (PostgreSQL 16 + server/migrations/)           │
│  │     schools · grades_classes · users · role_profiles                 │
│  │     parent_student_links · subjects_courses · assignments            │
│  │     submissions · attendance_records · announcements                 │
│  │     home_school_messages · ai_sessions · ai_usage_logs               │
│  └── Local Disk Object Storage (/var/lib/trieduos/storage)              │
│        schools/{schoolId}/{homework|lesson-materials|avatars}/...       │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Key Capabilities

1. **Unified K12 Application Shell**:
   - **Teacher Workspace**: Overview, AI Lesson Prep Copilot + Courseware Library, K12 Classes & Attendance, Assignments & Grading, and Class Admin / Announcements.
   - **Student Workspace**: Daily Schedule & Overview, Homework & Feedback, Socratic AI Tutor, Mistake Notebook, and Learning Progress.
   - **Parent Workspace**: Child Progress Insights, AI Weekly Reports, Attendance & School Notices, and Home-School Communication.
2. **Full i18n (`zh-CN` & `en`)**:
   - All navigation, role labels, status badges, and copy live in typed dictionaries (`src/client/i18n/dictionaries/`), with `localStorage` persistence and automated key-parity tests.
3. **Configurable Multi-Provider AI Engine**:
   - Supports OpenAI, Google Gemini, Anthropic Claude, Custom OpenAI-compatible endpoints, and a safe local fallback (`mock`) when external API keys are omitted.
4. **PostgreSQL 16 Data Model & Bare-Metal Storage**:
   - Embedded and on-disk PostgreSQL 16 SQL migrations in `server/migrations/`, Go + Gin backend in `server/`, and local disk attachment storage (`STORAGE_DIR`).

---

## Local Development

### 1. Prerequisites
- Node.js 22+ & npm 10+
- Go 1.24+ (matching `server/go.mod`)
- PostgreSQL 16

### 2. Install Frontend Dependencies
```bash
npm install
```

### 3. Configure Local Environment Variables
```bash
cp .env.example .env.local
cp deploy/baremetal/trieduos.env.example server/.env
```
Configure `DATABASE_URL` pointing to your local PostgreSQL 16 instance. External AI keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`) can also be configured directly in the **AI Provider Settings** modal in the web UI.

### 4. Run Local Dev Servers
Start the Go + Gin backend on `:8787` (automatically applies PostgreSQL 16 migrations on startup):
```bash
cd server && go run ./cmd/server
```
In a separate terminal, start the Vite frontend dev server on `:5173` (proxies `/api/*` to `http://127.0.0.1:8787`):
```bash
npm run dev
```

---

## Verification & Quality Checks

### Frontend & Shared Modules
```bash
npm run lint        # ESLint across src/ and tests/
npm run typecheck   # Strict TypeScript checks (client and tests)
npm test            # Vitest frontend, i18n parity, STEM, and shared unit tests
npm run build       # Production Vite client build -> dist/client
```

### Go + Gin Backend
```bash
cd server
go vet ./...
go test ./...
```

---

## Bare-Metal Deployment (`eduos.297782.xyz`)

### Automatic Deployment via GitHub Actions

Pushes to `main` (or manual `workflow_dispatch` runs) trigger `.github/workflows/deploy-baremetal.yml`, which automatically:

1. Installs frontend dependencies (`npm ci`) and builds `dist/client` (`npm run build`).
2. Runs `go vet ./...` and `go test -v -race ./...` against a PostgreSQL 16 service container.
3. Cross-compiles a static Linux `amd64` Go binary (`dist/trieduos-server`).
4. Syncs `dist/client`, `server/migrations`, `deploy/baremetal`, and `dist/trieduos-server` to `/opt/trieduos` on the bare-metal host via SSH/rsync.
5. Atomically swaps the binary, restarts the `systemd` service (`deploy/baremetal/trieduos.service`), and verifies `/api/health`.

**Required GitHub Actions Secrets:**
- `BAREMETAL_HOST`: Target bare-metal server hostname or IP.
- `BAREMETAL_USER`: SSH deployment user.
- `BAREMETAL_SSH_KEY`: SSH private key for deployment.
- `BAREMETAL_PORT` (optional): Custom SSH port (defaults to `22`).

### Bare-Metal Configuration Files
- `deploy/baremetal/trieduos.env.example`: Environment variables template for `/etc/trieduos/trieduos.env`
- `deploy/baremetal/trieduos.service`: `systemd` unit file
- `deploy/baremetal/nginx-trieduos.conf`: Nginx reverse proxy configuration for `eduos.297782.xyz`
- `deploy/baremetal/deploy.sh`: Atomic release & health-check deployment script
