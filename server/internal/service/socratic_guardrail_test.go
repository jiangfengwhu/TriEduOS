package service

import (
	"context"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestGuardSocraticOutput_DetectsAndRewritesLeaks(t *testing.T) {
	cases := []struct {
		name   string
		reply  string
		opts   SocraticGuardOptions
		leaked bool
	}{
		{
			name:   "zh_direct_final_answer",
			reply:  "根据求根公式计算，最终答案是 x = 4。",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", Subject: "数学"},
			leaked: true,
		},
		{
			name:   "zh_direct_option",
			reply:  "排除其余选项后，本题选 B。",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "plan", Subject: "物理"},
			leaked: true,
		},
		{
			name:   "en_direct_answer",
			reply:  "After simplifying both sides, the final answer is 42.",
			opts:   SocraticGuardOptions{Role: "student", Locale: "en", ScaffoldStage: "derive", Subject: "Math"},
			leaked: true,
		},
		{
			name:   "full_code_dump",
			reply:  "你可以直接提交下面这段代码：\n```python\ndef solve(nums):\n    total = sum(nums)\n    return total // len(nums)\nprint(solve([1, 2, 3]))\n```",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", Subject: "信息科技"},
			leaked: true,
		},
		{
			name:   "reference_answer_match",
			reply:  "把条件代入后你会得到 2x+3y=12 这个结果。",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", ReferenceAnswers: []string{"2x+3y=12"}},
			leaked: true,
		},
		{
			name:   "teacher_never_blocked",
			reply:  "正确答案：B，最终答案是 x = 4。",
			opts:   SocraticGuardOptions{Role: "teacher", Locale: "zh-CN", ReferenceAnswers: []string{"B"}},
			leaked: false,
		},
		{
			name:   "healthy_socratic_prompt_passes",
			reply:  "很棒的思路！你已经找出了已知条件，下一步可以想一想哪一条公式能把斜边和两条直角边联系起来？",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "plan", ReferenceAnswers: []string{"5"}},
			leaked: false,
		},
		{
			name:   "zh_latex_boxed_answer_leaked",
			reply:  "把方程移项化简后得到 $\\boxed{x=9}$，你明白了吗？",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", Subject: "数学"},
			leaked: true,
		},
		{
			name:   "zh_display_math_conclusion_leaked",
			reply:  "综上解得：$$x = 42$$",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", Subject: "数学"},
			leaked: true,
		},
		{
			name:   "zh_direct_conclusion_leaked",
			reply:  "移项后合并同类项，因此 x = 7。",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "derive", Subject: "数学"},
			leaked: true,
		},
		{
			name:   "en_direct_conclusion_leaked",
			reply:  "Subtracting 7 from both sides, therefore x = 5.",
			opts:   SocraticGuardOptions{Role: "student", Locale: "en", ScaffoldStage: "derive", Subject: "Math"},
			leaked: true,
		},
		{
			name:   "normal_theorem_formula_not_false_positive",
			reply:  "我们先复习勾股定理：$$a^2 + b^2 = c^2$$。你能试着把已知的两条直角边代入左边吗？",
			opts:   SocraticGuardOptions{Role: "student", Locale: "zh-CN", ScaffoldStage: "plan", Subject: "数学"},
			leaked: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := GuardSocraticOutput(tc.reply, tc.opts)
			if res.Leaked != tc.leaked {
				t.Fatalf("expected leaked=%v, got %v (reason=%s, reply=%q)", tc.leaked, res.Leaked, res.Reason, res.Reply)
			}
			if tc.leaked {
				if strings.Contains(res.Reply, "最终答案是 x = 4") || strings.Contains(res.Reply, "本题选 B") || strings.Contains(res.Reply, "2x+3y=12") {
					t.Fatalf("rewritten reply still leaked answer: %s", res.Reply)
				}
			} else if res.Reply != tc.reply {
				t.Fatalf("non-leaking reply should remain unchanged")
			}
		})
	}
}

func TestStudentStreamGuard_BlocksLeakedAnswerBeforeEmitting(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张宇涵")

	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:             "student",
		Locale:           "zh-CN",
		ScaffoldStage:    "derive",
		Subject:          "数学",
		ReferenceAnswers: []string{"x=5"},
		UserID:           "stu_1",
	}, pii, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("你好 [STU")
	guard.Push("DENT_1]，我们一起看。")
	guard.Push("所以最终答案是 x=5")
	finalReply := guard.Finalize("你好 [STUDENT_1]，我们一起看。所以最终答案是 x=5")

	if strings.Contains(emitted.String(), "最终答案是") || strings.Contains(emitted.String(), "x=5") {
		t.Fatalf("leaked answer was emitted to stream client: %q", emitted.String())
	}
	if emitted.String() != finalReply {
		t.Fatalf("streamed output and final persisted reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
	if !strings.Contains(emitted.String(), "张宇涵") {
		t.Fatalf("expected safe prefix PII placeholder to be restored, got: %q", emitted.String())
	}
}

func TestStudentStreamGuard_BuffersUnclosedLatexBoxedLeak(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "数学",
		UserID:        "stu_2",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("先移项化简，")
	guard.Push("结果是 $\\box")
	guard.Push("ed{42}$。")
	finalReply := guard.Finalize("先移项化简，结果是 $\\boxed{42}$。")

	if !guard.Triggered() {
		t.Fatalf("expected StudentStreamGuard to trigger on boxed LaTeX leak")
	}
	if strings.Contains(emitted.String(), "\\boxed") || strings.Contains(emitted.String(), "42") {
		t.Fatalf("boxed LaTeX leak was emitted to stream client: %q", emitted.String())
	}
	if guard.SafeFinish() != finalReply {
		t.Fatalf("SafeFinish() mismatch: got %q, want %q", guard.SafeFinish(), finalReply)
	}
}

func TestComputeTutorScaffoldStage_BlocksFirstTurnVerifySkip(t *testing.T) {
	// Zero historical user turns: student saying "验证"/"学会了" must NOT jump directly to "verify".
	if got := ComputeTutorScaffoldStage(nil, "我学会了，帮我验证一下答案", false, 0); got == "verify" {
		t.Fatalf("expected first-turn verify skip to be blocked, got %s", got)
	}
}

func TestVerifyStudentAssignmentAccess_RejectsAnonymousAndNilPool(t *testing.T) {
	if err := VerifyStudentAssignmentAccess(context.Background(), nil, nil, "asg_1"); err == nil {
		t.Fatalf("expected forbidden error for anonymous user")
	}
	student := &auth.AuthUser{ID: "stu_1", Role: "student"}
	if err := VerifyStudentAssignmentAccess(context.Background(), nil, student, "asg_1"); err == nil {
		t.Fatalf("expected forbidden error when pool is unavailable for student")
	}
	// Empty assignmentID is a no-op
	if err := VerifyStudentAssignmentAccess(context.Background(), nil, student, ""); err != nil {
		t.Fatalf("expected nil error for empty assignmentID, got %v", err)
	}
}
