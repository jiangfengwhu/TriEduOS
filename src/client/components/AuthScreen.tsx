import {
  Globe,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  School,
  Sparkles,
  UserPlus,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AIProviderId, AuthUser, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import { loginAccount, loginDemoAccount, registerAccount } from "../lib/api";

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  selectedProvider: AIProviderId;
  onOpenAIModal: () => void;
}

export function AuthScreen({
  onAuthenticated,
  selectedProvider,
  onOpenAIModal,
}: AuthScreenProps) {
  const { locale, setLocale, t } = useI18n();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("teacher");
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState<WorkspaceRole | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === "login"
          ? await loginAccount({ email, password })
          : await registerAccount({
              email,
              password,
              displayName,
              role,
              preferredLocale: locale,
            });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.auth.authErrorDefault);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin(targetRole: WorkspaceRole) {
    setError(null);
    setDemoLoading(targetRole);
    try {
      const res = await loginDemoAccount(targetRole);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.auth.authErrorDefault);
    } finally {
      setDemoLoading(null);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/30 to-sky-50/40 text-slate-900">
      {/* Top Bar */}
      <header className="border-b border-slate-200/80 bg-white/90 backdrop-blur-sm">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-sky-500 text-white shadow-sm">
              <School className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight">{t.brand.name}</span>
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                  {t.brand.k12Badge}
                </span>
              </div>
              <p className="hidden text-xs text-slate-500 sm:block">{t.brand.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenAIModal}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/40"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              <span className="hidden sm:inline">{t.ai.statusButton}:</span>
              <code className="font-mono text-indigo-700">{selectedProvider}</code>
            </button>

            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-medium">
              <Globe className="mx-1.5 hidden h-3.5 w-3.5 text-slate-500 sm:block" />
              <button
                type="button"
                onClick={() => setLocale("zh-CN")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  locale === "zh-CN" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
                }`}
              >
                {t.locale.zhCN}
              </button>
              <button
                type="button"
                onClick={() => setLocale("en")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  locale === "en" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
                }`}
              >
                {t.locale.en}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-8 px-4 py-10 sm:px-6 lg:grid-cols-12 lg:items-start">
        {/* Left: Brand & Quick Demo Panel */}
        <div className="space-y-6 lg:col-span-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-700">
              {t.brand.phaseBadge}
            </span>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900">
              {t.auth.welcomeTitle}
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600">
              {t.auth.welcomeSubtitle}
            </p>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h2 className="text-sm font-semibold text-slate-900">{t.auth.demoSectionTitle}</h2>
            <p className="mt-1 text-xs text-slate-500">{t.auth.demoSectionSubtitle}</p>

            <div className="mt-4 grid gap-2.5">
              <button
                type="button"
                disabled={demoLoading !== null}
                onClick={() => void handleDemoLogin("teacher")}
                className="flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50/50 px-4 py-3 text-left transition hover:bg-indigo-100/70 disabled:opacity-60"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
                    <School className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t.auth.demoTeacherBtn}</p>
                    <p className="text-xs text-slate-500">{t.roles.teacherDesc}</p>
                  </div>
                </div>
                {demoLoading === "teacher" && (
                  <span className="text-xs font-medium text-indigo-700">{t.auth.signingIn}</span>
                )}
              </button>

              <button
                type="button"
                disabled={demoLoading !== null}
                onClick={() => void handleDemoLogin("student")}
                className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 text-left transition hover:bg-emerald-100/70 disabled:opacity-60"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
                    <GraduationCap className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t.auth.demoStudentBtn}</p>
                    <p className="text-xs text-slate-500">{t.roles.studentDesc}</p>
                  </div>
                </div>
                {demoLoading === "student" && (
                  <span className="text-xs font-medium text-emerald-700">{t.auth.signingIn}</span>
                )}
              </button>

              <button
                type="button"
                disabled={demoLoading !== null}
                onClick={() => void handleDemoLogin("parent")}
                className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-left transition hover:bg-amber-100/70 disabled:opacity-60"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-600 text-white">
                    <HeartHandshake className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t.auth.demoParentBtn}</p>
                    <p className="text-xs text-slate-500">{t.roles.parentDesc}</p>
                  </div>
                </div>
                {demoLoading === "parent" && (
                  <span className="text-xs font-medium text-amber-700">{t.auth.signingIn}</span>
                )}
              </button>
            </div>
          </section>
        </div>

        {/* Right: Login / Register Form */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-6">
          <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-sm font-medium">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition ${
                mode === "login" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
              }`}
            >
              <KeyRound className="h-4 w-4" />
              <span>{t.auth.signInTab}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition ${
                mode === "register" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
              }`}
            >
              <UserPlus className="h-4 w-4" />
              <span>{t.auth.registerTab}</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === "register" && (
              <>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-600">
                    {t.auth.selectRoleLabel}
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(["teacher", "student", "parent"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRole(r)}
                        className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          role === r
                            ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                            : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {t.roles[r]}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.auth.displayNameLabel}
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t.auth.displayNamePlaceholder}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.auth.emailLabel}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.auth.emailPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.auth.passwordLabel}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.auth.passwordPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-60"
            >
              {mode === "login"
                ? submitting
                  ? t.auth.signingIn
                  : t.auth.signInButton
                : submitting
                  ? t.auth.registering
                  : t.auth.registerButton}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
