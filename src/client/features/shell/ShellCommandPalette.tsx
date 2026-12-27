import { Bot, Moon, SlidersHorizontal, Sparkles, Sun } from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import type { VisualDensity } from "@/core";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import type { ShellCommandGroup, ShellNavItem } from "./types";

const ROLE_COMMAND_AI_ACTIONS: Record<
  WorkspaceRole,
  Array<{ id: string; label: string; description: string; prompt: string }>
> = {
  teacher: [
    {
      id: "ai-teacher-lesson-goals",
      label: "AI 梳理本节课教学目标与板书",
      description: "唤起右侧全局个人助手，结合当前班级与页签生成教学提纲",
      prompt: "请结合当前授课班级与活页上下文，帮我梳理本节课的 3 个核心教学目标与板书结构。",
    },
    {
      id: "ai-teacher-homework-digest",
      label: "AI 汇总近期作业提交与薄弱点",
      description: "调用教务工具核查未交作业同学与共性错题",
      prompt: "帮我查看当前班级最近的作业提交情况，汇总未交名单并提炼 3 个共性薄弱知识点。",
    },
  ],
  student: [
    {
      id: "ai-student-study-plan",
      label: "AI 规划今晚 45 分钟高效自习",
      description: "结合当前待交作业与错题生成分时段复习清单",
      prompt: "请结合我当前的作业与错题情况，帮我安排今晚 45 分钟的高效自习节奏。",
    },
    {
      id: "ai-student-mistake-tips",
      label: "AI 整理近期错题避坑便签",
      description: "提炼 3 条考前易错点与苏格拉底自查问题",
      prompt: "把我的近期错题整理成 3 条考前避坑便签，并用 2 个自查问题考考我。",
    },
  ],
  parent: [
    {
      id: "ai-parent-weekly-highlights",
      label: "AI 解读孩子本周学习亮点",
      description: "以温暖低焦虑口吻生成居家鼓励建议",
      prompt: "请用温暖鼓励的口吻解读孩子本周的学习亮点，并给出今晚可以聊的两个轻松话题。",
    },
    {
      id: "ai-parent-leave-draft",
      label: "AI 起草礼貌家校沟通/请假留言",
      description: "快速生成简洁得体的班主任沟通便签",
      prompt: "帮我起草一条给班主任的礼貌家校沟通留言，语言温和清晰。",
    },
  ],
};

export interface ShellCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  commandGroups?: ShellCommandGroup[];
  assistantOpen: boolean;
  onToggleAssistant: () => void;
  onOpenAssistantWithPrompt: (prompt: string, opts?: { autoSend?: boolean }) => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (density: VisualDensity) => void;
  densityOptions: ReadonlyArray<{ value: VisualDensity; label: string; hint: string }>;
  onOpenAISettings: () => void;
}

export function ShellCommandPalette({
  open,
  onOpenChange,
  role,
  navItems,
  activeTab,
  onSelectTab,
  commandGroups,
  assistantOpen,
  onToggleAssistant,
  onOpenAssistantWithPrompt,
  theme,
  onSetTheme,
  density,
  onSetDensity,
  densityOptions,
  onOpenAISettings,
}: ShellCommandPaletteProps) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      showCloseButton
      stock="paper"
      title="快捷命令面板"
      description={
        commandGroups && commandGroups.length > 0
          ? "搜索班级、学生、作业、高频教务动作、活页栏目或排版偏好"
          : "快速切换活页栏目、主题纸面、排版密度或个人 AI 配置"
      }
    >
      <CommandInput
        placeholder={
          commandGroups && commandGroups.length > 0
            ? "输入班级、学生、作业、快捷动作或栏目名..."
            : "输入栏目名、主题、密度或操作..."
        }
      />
      <CommandList>
        <CommandEmpty>未找到匹配的活页命令。</CommandEmpty>
        {commandGroups && commandGroups.length > 0
          ? commandGroups
              .filter((group) => group.items.length > 0)
              .map((group) => (
                <div key={group.id} data-testid={`command-group-${group.id}`}>
                  <CommandGroup heading={group.heading}>
                    {group.items.map((item) => (
                      <CommandItem
                        key={item.id}
                        value={[item.label, item.description, ...(item.keywords ?? [])]
                          .filter(Boolean)
                          .join(" ")}
                        data-testid={`command-item-${item.id}`}
                        onSelect={() => {
                          onOpenChange(false);
                          item.onSelect();
                        }}
                      >
                        {item.icon}
                        <div className="min-w-0 flex-1">
                          <span className="block truncate">{item.label}</span>
                          {item.description ? (
                            <span className="block truncate text-xs text-ink-muted">
                              {item.description}
                            </span>
                          ) : null}
                        </div>
                        {item.shortcut ? (
                          <CommandShortcut>{item.shortcut}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                  <CommandSeparator />
                </div>
              ))
          : null}
        <CommandGroup heading="全局个人助手">
          <CommandItem
            data-testid="command-item-toggle-global-assistant"
            onSelect={() => {
              onOpenChange(false);
              onToggleAssistant();
            }}
          >
            <Sparkles className="size-4 text-marker" />
            <div className="min-w-0 flex-1">
              <span className="block truncate">
                {assistantOpen ? "收起右侧全局个人助手" : "唤起右侧全局个人助手"}
              </span>
              <span className="block truncate text-xs text-ink-muted">
                自动感知当前页签与选中对象，跨页切换不中断对话
              </span>
            </div>
            <CommandShortcut>⌘J</CommandShortcut>
          </CommandItem>
          {ROLE_COMMAND_AI_ACTIONS[role].map((aiAct) => (
            <CommandItem
              key={aiAct.id}
              value={`${aiAct.label} ${aiAct.description} AI 助手`}
              data-testid={`command-item-${aiAct.id}`}
              onSelect={() => {
                onOpenChange(false);
                onOpenAssistantWithPrompt(aiAct.prompt, { autoSend: false });
              }}
            >
              <Sparkles className="size-4 text-marker" />
              <div className="min-w-0 flex-1">
                <span className="block truncate">{aiAct.label}</span>
                <span className="block truncate text-xs text-ink-muted">
                  {aiAct.description}
                </span>
              </div>
              <CommandShortcut>AI</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="活页导航">
          {navItems.map((item) => (
            <CommandItem
              key={item.id}
              onSelect={() => {
                onSelectTab(item.id);
                onOpenChange(false);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {activeTab === item.id ? <CommandShortcut>当前</CommandShortcut> : null}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="纸面与排版偏好">
          <CommandItem
            onSelect={() => {
              onSetTheme(theme === "dark" ? "light" : "dark");
              onOpenChange(false);
            }}
          >
            {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
          </CommandItem>
          {densityOptions.map((opt) => (
            <CommandItem
              key={opt.value}
              onSelect={() => {
                onSetDensity(opt.value);
                onOpenChange(false);
              }}
            >
              <SlidersHorizontal className="size-4" />
              <span>排版密度：{opt.label}（{opt.hint}）</span>
              {density === opt.value ? <CommandShortcut>当前</CommandShortcut> : null}
            </CommandItem>
          ))}
          <CommandItem
            onSelect={() => {
              onOpenChange(false);
              onOpenAISettings();
            }}
          >
            <Bot className="size-4" />
            <span>个人 BYOK AI 配置与配额</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
