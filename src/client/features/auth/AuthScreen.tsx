import { useState, type SyntheticEvent } from "react";
import { BookOpen, Eye, GraduationCap, HeartHandshake, LogIn, Moon, Sparkles, Sun, UserPlus } from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import { loginAccount, loginDemoAccount, registerAccount, startSandboxTour } from "@/api";
import { useTheme } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Desk } from "@/components/ui/desk";
import { Doodle } from "@/components/ui/doodle";
import { Folder, FolderContent, FolderTab, FolderTabs } from "@/components/ui/folder";
import { Highlight } from "@/components/ui/highlight";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
import { Paper } from "@/components/ui/paper";
import { PeelCorner, PeelCornerPage, PeelCornerUnder } from "@/components/ui/peel-corner";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteFooter, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  initialNotice?: string | null;
}

const ROLE_HIGHLIGHTS: Array<{
  role: WorkspaceRole;
  title: string;
  subtitle: string;
  color: "yellow" | "green" | "blue";
  note: string;
  tag: string;
}> = [
  {
    role: "teacher",
    title: "教师端 · 备课与批改台",
    subtitle: "班级花名册、课表考勤、作业批改与成绩册一页摊开",
    color: "yellow",
    note: "AI 助教嵌入教案与作业旁，随手润色、出题与学情归因。",
    tag: "教研手账",
  },
  {
    role: "student",
    title: "学生端 · 沉浸自习本",
    subtitle: "作业作答、教材精读、FSRS 错题复习与苏格拉底追问",
    color: "blue",
    note: "不直接给答案，像同桌一样循循善诱，帮你把薄弱点真正嚼透。",
    tag: "自习活页",
  },
  {
    role: "parent",
    title: "家长端 · 温暖陪伴信笺",
    subtitle: "低焦虑成长周报、课堂正向亮点、请假与家校对话",
    color: "green",
    note: "告别冷冰冰的分数排名，看见孩子每天的进步与闪光点。",
    tag: "家校信笺",
  },
];

export function AuthScreen({ onAuthenticated, initialNotice }: AuthScreenProps) {
  const { theme, setTheme } = useTheme();
  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [registerRole, setRegisterRole] = useState<"student" | "parent">("student");
  const [displayName, setDisplayName] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isBusy = busyKey !== null;

  async function handleLoginSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!identifier.trim() || !password) {
      setErrorMsg("请输入邮箱或手机号以及登录密码。");
      return;
    }
    setErrorMsg(null);
    setBusyKey("login");
    try {
      const res = await loginAccount({
        email: identifier.trim(),
        password,
      });
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "登录失败，请检查账号或密码。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRegisterSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!displayName.trim() || !registerEmail.trim() || registerPassword.length < 6) {
      setErrorMsg("请填写姓名、有效邮箱及至少 6 位密码。");
      return;
    }
    setErrorMsg(null);
    setBusyKey("register");
    try {
      const res = await registerAccount({
        role: registerRole,
        displayName: displayName.trim(),
        email: registerEmail.trim(),
        password: registerPassword,
      });
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "注册失败，请稍后重试。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDemoLogin(role: WorkspaceRole) {
    setErrorMsg(null);
    setBusyKey(`demo:${role}`);
    try {
      const res = await loginDemoAccount(role);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "演示账号登录暂不可用，请尝试只读沙盒或正式登录。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSandboxStart(role: WorkspaceRole) {
    setErrorMsg(null);
    setBusyKey(`sandbox:${role}`);
    try {
      const res = await startSandboxTour(role);
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "无法启动 30 秒只读沙盒体验，请稍后再试。");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Desk
      as="main"
      seed="trieduos-auth-desk"
      data-testid="auth-screen"
      className="min-h-svh w-full overflow-x-clip px-4 py-6 sm:px-8 sm:py-10"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {/* Top Desk Strip */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="TriEduOS"
              sub="K12"
              tone="marker"
              size={54}
              seed="auth-brand-seal"
              decorative
            />
            <div>
              <p className="font-hand text-xl font-bold tracking-tight text-ink">
                三元教育活页工作台
              </p>
              <p className="text-sm text-ink-muted">
                TriEduOS · 教师 · 学生 · 家长 · 真实纸墨手感
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Stamp
              text="LOOSELEAF"
              shape="rect"
              ink="ink-you"
              size={84}
              tilt={-3}
              seed="auth-stamp-ll"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="auth-theme-toggle"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={theme === "dark" ? "切换到日间暖纸模式" : "切换到夜间暖炭模式"}
            >
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span>{theme === "dark" ? "日间暖纸" : "夜间暖炭"}</span>
            </Button>
          </div>
        </header>

        {/* Main Spread: Left Open Looseleaf Notebook, Right Clean Paper Auth Card */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left Spread: Open Notebook + Role Sticky Notes + PeelCorner Sandbox */}
          <section className="flex flex-col gap-6 lg:col-span-7" aria-label="产品亮点与三端活页">
            <Notebook
              binding="spiral"
              side="start"
              pages={2}
              rules="ruled"
              seed="auth-hero-notebook"
              className="w-full"
            >
              <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-2">
                    <NotebookTitle className="text-2xl sm:text-3xl">
                      把教研、自习与家校陪伴，摊开在{" "}
                      <Highlight tone="yellow">同一张书桌上</Highlight>
                    </NotebookTitle>
                    <p className="max-w-xl text-base text-ink-soft">
                      远离冰冷繁杂的后台报表。每一页教案、每一张作业纸、每一封家长周报，都以真实纸张与手绘墨线的温度呈现。
                    </p>
                  </div>
                  <Doodle name="sparkle" size={40} accent="hi" seed="auth-hero-doodle" />
                </div>

                <Bubble variant="tinted" shape="note" align="start">
                  <BubbleContent>
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                      <Sparkles className="size-4 text-marker" />
                      嵌入式纸条 AI 助教：
                    </span>{" "}
                    不遮挡视线、不悬浮打扰，在当前活页旁随时提供备课灵感、苏格拉底追问与成长解读。
                  </BubbleContent>
                </Bubble>

                <Separator />

                {/* Three Role Sticky Notes */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  {ROLE_HIGHLIGHTS.map((item) => (
                    <StickyNote
                      key={item.role}
                      color={item.color}
                      seed={`auth-sticky-${item.role}`}
                      tilt
                      className="min-h-40"
                    >
                      <StickyNoteTitle className="text-base font-bold">
                        {item.title}
                      </StickyNoteTitle>
                      <StickyNoteContent className="text-sm leading-relaxed">
                        {item.note}
                      </StickyNoteContent>
                      <StickyNoteFooter className="text-xs text-ink-muted">
                        #{item.tag}
                      </StickyNoteFooter>
                    </StickyNote>
                  ))}
                </div>
              </div>
            </Notebook>

            {/* PeelCorner 30s Read-Only Sandbox Experience */}
            <PeelCorner seed="auth-sandbox-peel" corner="bottom-right" className="w-full">
              <PeelCornerPage stock="index-card" className="p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Eye className="size-4 text-ink-you" />
                      <h2 className="font-hand text-lg font-bold text-ink">
                        30 秒免注册 · 只读沙盒体验
                      </h2>
                    </div>
                    <p className="text-sm text-ink-muted">
                      无需输入密码，立即以只读模式漫游教师、学生或家长工作台（不修改真实数据）。
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="auth-sandbox-teacher"
                      disabled={isBusy}
                      onClick={() => void handleSandboxStart("teacher")}
                    >
                      <GraduationCap className="size-4" />
                      <span>{busyKey === "sandbox:teacher" ? "进入中..." : "教师沙盒"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="auth-sandbox-student"
                      disabled={isBusy}
                      onClick={() => void handleSandboxStart("student")}
                    >
                      <BookOpen className="size-4" />
                      <span>{busyKey === "sandbox:student" ? "进入中..." : "学生沙盒"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="auth-sandbox-parent"
                      disabled={isBusy}
                      onClick={() => void handleSandboxStart("parent")}
                    >
                      <HeartHandshake className="size-4" />
                      <span>{busyKey === "sandbox:parent" ? "进入中..." : "家长沙盒"}</span>
                    </Button>
                  </div>
                </div>
              </PeelCornerPage>
              <PeelCornerUnder className="flex items-end justify-end p-4 text-xs font-bold text-ink-you">
                SANDBOX_READ_ONLY · 安全只读保护
              </PeelCornerUnder>
            </PeelCorner>
          </section>

          {/* Right Spread: Clean Paper Auth Card + Quick Demo Folder */}
          <section className="flex flex-col gap-5 lg:col-span-5" aria-label="登录与注册">
            <Paper
              stock="paper"
              tape="top"
              seed="auth-form-paper"
              className="w-full p-6 sm:p-7"
            >
              <div className="mb-5 flex items-center justify-between gap-2">
                <div>
                  <h1 className="font-hand text-2xl font-bold text-ink">欢迎回到书桌</h1>
                  <p className="text-sm text-ink-muted">使用正式账号登录，或创建新的学习档案</p>
                </div>
                <Stamp text="WELCOME" shape="round" ink="red" size={62} tilt={6} seed="auth-checkin" />
              </div>

              {initialNotice ? (
                <Alert className="mb-4">
                  <AlertTitle>提示</AlertTitle>
                  <AlertDescription>{initialNotice}</AlertDescription>
                </Alert>
              ) : null}

              {errorMsg ? (
                <Alert variant="destructive" className="mb-4">
                  <AlertTitle>操作未完成</AlertTitle>
                  <AlertDescription>{errorMsg}</AlertDescription>
                </Alert>
              ) : null}

              <Tabs
                value={authTab}
                onValueChange={(v) => {
                  setAuthTab(v as "login" | "register");
                  setErrorMsg(null);
                }}
              >
                <TabsList className="mb-5 w-full">
                  <TabsTrigger value="login" className="flex-1">
                    <LogIn className="size-4" />
                    <span>账号登录</span>
                  </TabsTrigger>
                  <TabsTrigger value="register" className="flex-1">
                    <UserPlus className="size-4" />
                    <span>新用户注册</span>
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="login">
                  <form className="flex flex-col gap-4" onSubmit={(e) => void handleLoginSubmit(e)}>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-login-email">邮箱或手机号</Label>
                      <Input
                        id="auth-login-email"
                        name="identifier"
                        type="text"
                        autoComplete="username"
                        data-testid="auth-login-identifier-input"
                        placeholder="例如：teacher@school.edu.cn"
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-login-password">密码</Label>
                      <Input
                        id="auth-login-password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        data-testid="auth-login-password-input"
                        placeholder="请输入登录密码"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <Button
                      type="submit"
                      data-testid="auth-login-submit"
                      className="mt-1 w-full"
                      disabled={isBusy}
                    >
                      <LogIn className="size-4" />
                      <span>{busyKey === "login" ? "正在打开工作台..." : "登录工作台"}</span>
                    </Button>
                  </form>
                </TabsContent>

                <TabsContent value="register">
                  <form className="flex flex-col gap-4" onSubmit={(e) => void handleRegisterSubmit(e)}>
                    <div className="flex flex-col gap-1.5">
                      <Label>选择身份</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant={registerRole === "student" ? "default" : "outline"}
                          onClick={() => setRegisterRole("student")}
                          disabled={isBusy}
                        >
                          <BookOpen className="size-4" />
                          <span>我是学生</span>
                        </Button>
                        <Button
                          type="button"
                          variant={registerRole === "parent" ? "default" : "outline"}
                          onClick={() => setRegisterRole("parent")}
                          disabled={isBusy}
                        >
                          <HeartHandshake className="size-4" />
                          <span>我是家长</span>
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-reg-name">姓名</Label>
                      <Input
                        id="auth-reg-name"
                        type="text"
                        placeholder="请输入真实姓名"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-reg-email">电子邮箱</Label>
                      <Input
                        id="auth-reg-email"
                        type="email"
                        autoComplete="email"
                        placeholder="name@example.com"
                        value={registerEmail}
                        onChange={(e) => setRegisterEmail(e.target.value)}
                        disabled={isBusy}
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="auth-reg-password">设置密码（至少 6 位）</Label>
                      <Input
                        id="auth-reg-password"
                        type="password"
                        autoComplete="new-password"
                        placeholder="请设置登录密码"
                        value={registerPassword}
                        onChange={(e) => setRegisterPassword(e.target.value)}
                        disabled={isBusy}
                        minLength={6}
                        required
                      />
                    </div>

                    <Button type="submit" className="mt-1 w-full" disabled={isBusy}>
                      <UserPlus className="size-4" />
                      <span>{busyKey === "register" ? "正在创建档案..." : "创建并进入工作台"}</span>
                    </Button>
                  </form>
                </TabsContent>
              </Tabs>
            </Paper>

            {/* Quick Demo Accounts Folder */}
            <Folder
              defaultValue="demo"
              stock="kraft"
              data-testid="auth-demo-folder"
              className="w-full max-w-none"
            >
              <FolderTabs>
                <FolderTab value="demo" data-testid="auth-demo-accounts-toggle">
                  演示账号一键体验
                </FolderTab>
                <FolderTab value="about">关于活页重建</FolderTab>
              </FolderTabs>
              <FolderContent value="demo" seed="auth-demo-folder" className="min-h-0 px-5 pt-6 pb-5">
                <p className="mb-3 text-sm text-ink-soft">
                  直接切入预置演示学校数据，体验完整三端交互：
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="auth-demo-teacher"
                    disabled={isBusy}
                    onClick={() => void handleDemoLogin("teacher")}
                  >
                    <GraduationCap className="size-4" />
                    <span>{busyKey === "demo:teacher" ? "登录中..." : "林老师"}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="auth-demo-student"
                    disabled={isBusy}
                    onClick={() => void handleDemoLogin("student")}
                  >
                    <BookOpen className="size-4" />
                    <span>{busyKey === "demo:student" ? "登录中..." : "陈同学"}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="auth-demo-parent"
                    disabled={isBusy}
                    onClick={() => void handleDemoLogin("parent")}
                  >
                    <HeartHandshake className="size-4" />
                    <span>{busyKey === "demo:parent" ? "登录中..." : "陈家长"}</span>
                  </Button>
                </div>
              </FolderContent>
              <FolderContent value="about" seed="auth-about-folder" className="min-h-0 px-5 pt-6 pb-5">
                <p className="text-sm leading-relaxed text-ink-soft">
                  TriEduOS 全新前端 100% 基于 MIT 开源手绘设计系统 <strong className="text-ink">Looseleaf</strong> 从零重建，完整保留 Go + Gin + PostgreSQL 16 后端契约与数据安全护栏。
                </p>
              </FolderContent>
            </Folder>
          </section>
        </div>
      </div>
    </Desk>
  );
}
