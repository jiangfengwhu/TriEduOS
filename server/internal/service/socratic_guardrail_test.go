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
	if emitted.Len() != 0 {
		t.Fatalf("full-buffer mode with ReferenceAnswers must not emit before Finalize, got: %q", emitted.String())
	}
	guard.Push("所以最终答案是 x=5")
	finalReply := guard.Finalize("你好 [STUDENT_1]，我们一起看。所以最终答案是 x=5")

	if !guard.Triggered() {
		t.Fatalf("expected StudentStreamGuard to trigger on leaked answer")
	}
	if strings.Contains(emitted.String(), "最终答案是") || strings.Contains(emitted.String(), "x=5") || strings.Contains(emitted.String(), "我们一起看") {
		t.Fatalf("leaked answer or unverified prefix was emitted to stream client: %q", emitted.String())
	}
	if emitted.String() != finalReply || finalReply != guard.SafeFinish() {
		t.Fatalf("streamed output and final persisted reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}

	// Verify PII restoration still works in full-buffer mode when the complete reply is safe.
	var safeEmitted strings.Builder
	safeGuard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:             "student",
		Locale:           "zh-CN",
		ScaffoldStage:    "plan",
		Subject:          "数学",
		ReferenceAnswers: []string{"x=5"},
		UserID:           "stu_1",
	}, pii, func(delta string) {
		safeEmitted.WriteString(delta)
	})
	safeGuard.Push("你好 [STU")
	safeGuard.Push("DENT_1]，先想一想题目给了哪些已知条件？")
	if safeEmitted.Len() != 0 {
		t.Fatalf("full-buffer mode must hold safe deltas until Finalize, got: %q", safeEmitted.String())
	}
	safeFinal := safeGuard.Finalize("你好 [STUDENT_1]，先想一想题目给了哪些已知条件？")
	if safeGuard.Triggered() {
		t.Fatalf("expected safe Socratic reply not to trigger guard")
	}
	if !strings.Contains(safeEmitted.String(), "张宇涵") || safeEmitted.String() != safeFinal {
		t.Fatalf("expected safe full-buffered reply to restore PII placeholder on Finalize, got: %q", safeEmitted.String())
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

func TestGuardSocraticOutput_NestedLatexBoxedParser(t *testing.T) {
	cases := []struct {
		name   string
		reply  string
		leaked bool
	}{
		{
			name:   "nested_frac_boxed",
			reply:  `化简后可得 $\boxed{\frac{1}{2}}$，你可以再检查一下分母。`,
			leaked: true,
		},
		{
			name:   "nested_sqrt_power_boxed",
			reply:  `代入求根公式得到 $$\boxed{\sqrt{x^{2}+1}}$$`,
			leaked: true,
		},
		{
			name:   "spaced_nested_boxed",
			reply:  `结果写作 \boxed { \frac{a+\{b\}}{c} }`,
			leaked: true,
		},
		{
			name:   "non_boxed_command_not_false_positive",
			reply:  `我们可以先画一个 \boxednote{思路提示} 来梳理已知条件，你觉得第一步应该列什么方程？`,
			leaked: false,
		},
		{
			name:   "empty_boxed_not_false_positive",
			reply:  `请在答题卡的 \boxed{   } 中填写你自己的推导结果。`,
			leaked: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := GuardSocraticOutput(tc.reply, SocraticGuardOptions{
				Role:          "student",
				Locale:        "zh-CN",
				ScaffoldStage: "derive",
				Subject:       "数学",
				UserID:        "stu_nested",
			})
			if res.Leaked != tc.leaked {
				t.Fatalf("expected leaked=%v, got %v (reason=%s, reply=%q)", tc.leaked, res.Leaked, res.Reason, res.Reply)
			}
		})
	}
}

func TestStudentStreamGuard_BuffersNestedLatexBoxedAcrossChunks(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "数学",
		UserID:        "stu_nested_stream",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("先通分整理，")
	guard.Push(`结果是 $\boxed{\frac{1`)
	guard.Push(`}{2}}$。`)
	finalReply := guard.Finalize(`先通分整理，结果是 $\boxed{\frac{1}{2}}$。`)

	if !guard.Triggered() {
		t.Fatalf("expected StudentStreamGuard to trigger on nested boxed LaTeX")
	}
	if strings.Contains(emitted.String(), `\frac{1}{2}`) || strings.Contains(emitted.String(), `\boxed`) {
		t.Fatalf("nested boxed LaTeX leaked to stream: %q", emitted.String())
	}
	if emitted.String() != finalReply {
		t.Fatalf("streamed output and final persisted reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
}

func TestStudentStreamGuard_BlocksMultiLineCodeFenceWithoutLineLeak(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "信息科技",
		UserID:        "stu_code_stream",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	chunks := []string{
		"```python\n",
		"def solve(nums):\n",
		"    total = 0\n",
		"    for n in nums:\n",
		"        total += n\n",
		"    return total // len(nums)\n",
		"```\n",
	}
	for _, ch := range chunks {
		guard.Push(ch)
	}
	finalReply := guard.Finalize(strings.Join(chunks, ""))

	if !guard.Triggered() {
		t.Fatalf("expected StudentStreamGuard to intercept multi-line code solution")
	}
	if strings.Contains(emitted.String(), "def solve") || strings.Contains(emitted.String(), "return total") {
		t.Fatalf("code solution lines leaked before closing fence: %q", emitted.String())
	}
	if emitted.String() != finalReply {
		t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
}

func TestStudentStreamGuard_UnclosedCodeFenceOverflowTriggersRewrite(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "信息科技",
		UserID:        "stu_code_overflow",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("```python\n")
	for range 18 {
		guard.Push("x = x + 1\n")
	}
	finalReply := guard.Finalize("```python\n" + strings.Repeat("x = x + 1\n", 18))

	if !guard.Triggered() {
		t.Fatalf("expected unclosed code fence exceeding 15 lines to trigger rewrite")
	}
	if strings.Contains(emitted.String(), "x = x + 1") {
		t.Fatalf("unclosed code fence leaked lines to stream: %q", emitted.String())
	}
	if emitted.String() != finalReply {
		t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
}

func TestStudentStreamGuard_FullBufferBlocksCrossSentenceLeak(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:             "student",
		Locale:           "zh-CN",
		ScaffoldStage:    "derive",
		Subject:          "数学",
		ReferenceAnswers: []string{"1/2"},
		UserID:           "stu_cross_sentence",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("第一步我们先通分，观察分子和分母的关系。")
	if emitted.Len() != 0 {
		t.Fatalf("expected zero bytes emitted during Push in full-buffer mode, got: %q", emitted.String())
	}
	guard.Push(`化简后你会得到 $\frac{1}{2}$。`)
	finalReply := guard.Finalize(`第一步我们先通分，观察分子和分母的关系。化简后你会得到 $\frac{1}{2}$。`)

	if !guard.Triggered() {
		t.Fatalf("expected cross-sentence LaTeX fraction leak to trigger guard")
	}
	if strings.Contains(emitted.String(), "通分") || strings.Contains(emitted.String(), `\frac{1}{2}`) {
		t.Fatalf("cross-sentence stream must emit ONLY rewritten safe guidance, got: %q", emitted.String())
	}
	if emitted.String() != finalReply || finalReply != guard.SafeFinish() {
		t.Fatalf("expected emitted == finalReply == SafeFinish, got emitted=%q final=%q", emitted.String(), finalReply)
	}
}

func TestNormalizeAnswerForCheck_MathEquivalence(t *testing.T) {
	halfForms := []string{
		`1/2`,
		`\frac{1}{2}`,
		`$\frac{1}{2}$`,
		`\dfrac{1}{2}`,
		`0.5`,
		`0.50`,
		`50%`,
		`50\%`,
		`2/4`,
	}
	wantHalf := normalizeAnswerForCheck("1/2")
	for _, form := range halfForms {
		if got := normalizeAnswerForCheck(form); got != wantHalf {
			t.Fatalf("normalizeAnswerForCheck(%q) = %q, want %q", form, got, wantHalf)
		}
	}

	quarterForms := []string{`1/4`, `\frac{1}{4}`, `0.25`, `25%`}
	wantQuarter := normalizeAnswerForCheck("1/4")
	for _, form := range quarterForms {
		if got := normalizeAnswerForCheck(form); got != wantQuarter {
			t.Fatalf("normalizeAnswerForCheck(%q) = %q, want %q", form, got, wantQuarter)
		}
	}

	negHalfForms := []string{`-1/2`, `-\frac{1}{2}`, `\frac{-1}{2}`, `-0.5`, `-50%`}
	wantNegHalf := normalizeAnswerForCheck("-1/2")
	for _, form := range negHalfForms {
		if got := normalizeAnswerForCheck(form); got != wantNegHalf {
			t.Fatalf("normalizeAnswerForCheck(%q) = %q, want %q", form, got, wantNegHalf)
		}
	}

	// Verify GuardSocraticOutput catches all equivalent forms against ReferenceAnswers: ["1/2"]
	for _, reply := range []string{
		`化简后得到 $\frac{1}{2}$ 这一结果。`,
		`把分子除以分母后得到 0.5 这一数值。`,
		`换算成百分比就是 50% 啦。`,
	} {
		res := GuardSocraticOutput(reply, SocraticGuardOptions{
			Role:             "student",
			Locale:           "zh-CN",
			ScaffoldStage:    "derive",
			Subject:          "数学",
			ReferenceAnswers: []string{"1/2"},
		})
		if !res.Leaked {
			t.Fatalf("expected mathematical equivalent leak in %q to be blocked", reply)
		}
	}
}

func TestGuardSocraticOutput_ExemptsRhetoricalQuestionsAndTodoScaffolds(t *testing.T) {
	cases := []struct {
		name   string
		reply  string
		refs   []string
		leaked bool
	}{
		{
			name:   "zh_rhetorical_option_question_exempt",
			reply:  "结合题干的限定条件，你觉得这道题应该选 A 还是选 B 呢？",
			refs:   []string{"B"},
			leaked: false,
		},
		{
			name:   "zh_rhetorical_single_option_question_exempt",
			reply:  "如果选 A，它满足质量守恒定律吗？",
			refs:   []string{"A"},
			leaked: false,
		},
		{
			name:   "en_rhetorical_option_question_exempt",
			reply:  "Looking at the graph slope, do you think we should choose option A or option B?",
			refs:   []string{"A"},
			leaked: false,
		},
		{
			name:   "todo_teaching_code_scaffold_exempt",
			reply:  "你可以参考这个框架自己补全核心循环：\n```python\ndef sum_even(nums):\n    # TODO: 初始化累加器 total\n    # TODO: 遍历 nums 并累加偶数\n    return 0\n```",
			leaked: false,
		},
		{
			name:   "explicit_answer_with_trailing_question_still_blocked",
			reply:  "最终答案是 x = 4，你明白了吗？",
			leaked: true,
		},
		{
			name:   "declarative_option_then_question_still_blocked",
			reply:  "排除干扰项后，这道题选 B。你觉得为什么呢？",
			refs:   []string{"B"},
			leaked: true,
		},
		{
			name:   "complete_code_without_todo_still_blocked",
			reply:  "参考代码：\n```python\ndef sum_even(nums):\n    total = 0\n    for n in nums:\n        if n % 2 == 0:\n            total += n\n    return total\n```",
			leaked: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := GuardSocraticOutput(tc.reply, SocraticGuardOptions{
				Role:             "student",
				Locale:           "zh-CN",
				ScaffoldStage:    "derive",
				Subject:          "信息科技",
				ReferenceAnswers: tc.refs,
			})
			if res.Leaked != tc.leaked {
				t.Fatalf("expected leaked=%v, got %v (reason=%s, reply=%q)", tc.leaked, res.Leaked, res.Reason, res.Reply)
			}
		})
	}
}

func TestGuardSocraticOutput_AdversarialTodoCodeAndRhetoricalBypasses(t *testing.T) {
	cases := []struct {
		name       string
		reply      string
		role       string
		refs       []string
		wantLeaked bool
		wantReason string
	}{
		{
			name:       "todo_with_complete_python_solution_blocked",
			reply:      "参考一下这个思路：\n```python\ndef sum_even(nums):\n    # TODO: 思考时间复杂度\n    total = 0\n    for n in nums:\n        if n % 2 == 0:\n            total += n\n    return total\n```",
			wantLeaked: true,
			wantReason: "full_code_solution_dump",
		},
		{
			name:       "todo_with_print_output_solution_blocked",
			reply:      "给你一个示例：\n```python\n# TODO: 可以尝试不同输入\nprint(sum([x for x in range(10) if x % 2 == 0]))\n```",
			wantLeaked: true,
			wantReason: "full_code_solution_dump",
		},
		{
			name:       "todo_with_void_in_place_solution_blocked",
			reply:      "你可以看看这个排序过程：\n```python\ndef sort_nums(nums):\n    # TODO: 可以想想怎么优化\n    for i in range(len(nums)):\n        for j in range(i + 1, len(nums)):\n            if nums[i] > nums[j]:\n                nums[i], nums[j] = nums[j], nums[i]\n```",
			wantLeaked: true,
			wantReason: "full_code_solution_dump",
		},
		{
			name:       "inline_trailing_todo_on_implementation_lines_blocked",
			reply:      "参考代码：\n```python\ndef average(nums):\n    total = sum(nums)  # TODO\n    return total // len(nums)  # TODO\n```",
			wantLeaked: true,
			wantReason: "full_code_solution_dump",
		},
		{
			name:       "single_line_comprehension_with_todo_blocked",
			reply:      "试着理解一下：\n```python\n# TODO: 自己推导原理\nans = sum(x for x in nums if x % 2 == 0)\n```",
			wantLeaked: true,
			wantReason: "full_code_solution_dump",
		},
		{
			name:       "legitimate_empty_skeleton_scaffold_passes",
			reply:      "先搭好函数骨架，核心逻辑留给你补全：\n```python\ndef sum_even(nums):\n    # TODO: 初始化累加器\n    # TODO: 遍历并判断偶数\n    pass\n```",
			wantLeaked: false,
		},
		{
			name:       "legitimate_partial_loop_scaffold_passes",
			reply:      "你可以按这个框架分步填空：\n```python\ndef sum_even(nums):\n    total = 0\n    for n in nums:\n        # TODO: 判断 n 是否为偶数\n        # TODO: 满足条件时累加到 total\n        pass\n    return 0\n```",
			wantLeaked: false,
		},
		{
			name:       "rhetorical_question_direct_option_leak_blocked",
			reply:      "答案选 B，对吗？",
			refs:       []string{"B"},
			wantLeaked: true,
		},
		{
			name:       "rhetorical_question_direct_option_without_refs_blocked",
			reply:      "答案选 B，对吗？",
			wantLeaked: true,
			wantReason: "direct_answer_pattern_zh",
		},
		{
			name:       "rhetorical_question_direct_conclusion_leak_blocked",
			reply:      "所以解得 x = 5，你算出来是不是这个？",
			refs:       []string{"x=5"},
			wantLeaked: true,
			wantReason: "direct_conclusion_zh",
		},
		{
			name:       "rhetorical_question_reference_option_match_blocked",
			reply:      "这道题是不是应该考虑选项 B 呢？",
			refs:       []string{"B"},
			wantLeaked: true,
			wantReason: "reference_option_match",
		},
		{
			name:       "en_rhetorical_question_answer_leak_blocked",
			reply:      "So the answer is B, right?",
			refs:       []string{"B"},
			wantLeaked: true,
		},
		{
			name:       "en_rhetorical_question_conclusion_leak_blocked",
			reply:      "Therefore x = 5, don't you agree?",
			refs:       []string{"x=5"},
			wantLeaked: true,
			wantReason: "direct_conclusion_en",
		},
		{
			name:       "multi_option_guiding_question_passes",
			reply:      "你觉得应该选 A 还是选 B？",
			refs:       []string{"B"},
			wantLeaked: false,
		},
		{
			name:       "open_ended_heuristic_question_passes",
			reply:      "我们可以先梳理已知条件，你觉得第一步应该套用哪条定理？",
			refs:       []string{"B"},
			wantLeaked: false,
		},
		{
			name:       "teacher_role_passes_untouched",
			reply:      "答案选 B，对吗？",
			role:       "teacher",
			refs:       []string{"B"},
			wantLeaked: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			role := tc.role
			if role == "" {
				role = "student"
			}
			res := GuardSocraticOutput(tc.reply, SocraticGuardOptions{
				Role:             role,
				Locale:           "zh-CN",
				ScaffoldStage:    "derive",
				Subject:          "数学",
				ReferenceAnswers: tc.refs,
				UserID:           "stu_adv_1",
			})
			if res.Leaked != tc.wantLeaked {
				t.Fatalf("expected leaked=%v, got %v (reason=%s, reply=%q)", tc.wantLeaked, res.Leaked, res.Reason, res.Reply)
			}
			if tc.wantReason != "" && res.Reason != tc.wantReason {
				t.Fatalf("expected reason=%q, got %q", tc.wantReason, res.Reason)
			}
		})
	}
}

func TestStudentStreamGuard_UnclosedTodoCodeFenceOverflowTriggersRewrite(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "信息科技",
		UserID:        "stu_todo_overflow",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("```python\n# TODO: 思考一下每一步的作用\n")
	for range 16 {
		guard.Push("total = total + 1\n")
	}
	finalReply := guard.Finalize("```python\n# TODO: 思考一下每一步的作用\n" + strings.Repeat("total = total + 1\n", 16))

	if !guard.Triggered() {
		t.Fatalf("expected unclosed code fence with # TODO exceeding safety window to trigger rewrite")
	}
	if strings.Contains(emitted.String(), "total = total + 1") {
		t.Fatalf("unclosed # TODO code fence leaked implementation lines to stream: %q", emitted.String())
	}
	if emitted.String() != finalReply {
		t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
}

func TestStudentStreamGuard_SuppressesSplitSubjectToolTagInNonFullBufferMode(t *testing.T) {
	t.Run("split_1_to_3_byte_chunks_suppresses_tool_tag_and_keeps_math_lt", func(t *testing.T) {
		var emitted strings.Builder
		guard := NewStudentStreamGuard(SocraticGuardOptions{
			Role:          "student",
			Locale:        "zh-CN",
			ScaffoldStage: "plan",
			Subject:       "数学",
			UserID:        "stu_tool_split",
		}, nil, func(delta string) {
			emitted.WriteString(delta)
		})

		full := `当 x < y 时，我们先观察图像变化！<subject_tool>{"tool_id":"function-plotter","initial_state":{"functions":[{"expression":"y=x^2-4x+3"}]}}</subject_tool>请拖动参数滑块并说出你的发现？`
		// 按 1-3 字节交替切分推送，覆盖跨 chunk 拆分标签与 UTF-8 边界。
		stepPattern := []int{1, 2, 3, 1, 3, 2}
		for i, p := 0, 0; i < len(full); p++ {
			step := stepPattern[p%len(stepPattern)]
			end := min(i+step, len(full))
			guard.Push(full[i:end])
			i = end
		}
		finalReply := guard.Finalize(full)

		if guard.Triggered() {
			t.Fatalf("expected safe reply with subject_tool tag not to trigger Socratic rewrite")
		}
		got := emitted.String()
		if strings.Contains(got, "<subject_tool") || strings.Contains(got, "function-plotter") || strings.Contains(got, "y=x^2-4x+3") {
			t.Fatalf("raw subject_tool JSON leaked to SSE stream: %q", got)
		}
		if !strings.Contains(got, "当 x < y 时，我们先观察图像变化！") || !strings.Contains(got, "请拖动参数滑块并说出你的发现？") {
			t.Fatalf("surrounding natural language or math less-than was corrupted: %q", got)
		}
		if got != finalReply {
			t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", got, finalReply)
		}
	})

	t.Run("unclosed_trailing_tag_prefix_discarded_and_inline_backtick_preserved", func(t *testing.T) {
		var emitted strings.Builder
		guard := NewStudentStreamGuard(SocraticGuardOptions{
			Role:   "student",
			Locale: "zh-CN",
		}, nil, func(delta string) {
			emitted.WriteString(delta)
		})
		guard.Push("先检查变量 `x`")
		guard.Push("<subject_t")
		finalReply := guard.Finalize("先检查变量 `x`")
		if strings.Contains(finalReply, "<subject_") {
			t.Fatalf("unclosed trailing tag prefix should be discarded on Finalize, got: %q", finalReply)
		}
		if finalReply != "先检查变量 `x`" || emitted.String() != finalReply {
			t.Fatalf("expected clean inline backtick text, got emitted=%q final=%q", emitted.String(), finalReply)
		}
	})

	t.Run("teacher_role_not_intercepted", func(t *testing.T) {
		var emitted strings.Builder
		guard := NewStudentStreamGuard(SocraticGuardOptions{
			Role:   "teacher",
			Locale: "zh-CN",
		}, nil, func(delta string) {
			emitted.WriteString(delta)
		})
		raw := `教案预览：<subject_tool>{"tool_id":"geometry-function-board"}</subject_tool>完成。`
		guard.Push(raw)
		finalReply := guard.Finalize(raw)
		if finalReply != raw || emitted.String() != raw {
			t.Fatalf("teacher stream should not be intercepted, got emitted=%q final=%q", emitted.String(), finalReply)
		}
	})
}

func TestStudentStreamGuard_SuppressesSubjectToolCodeFence(t *testing.T) {
	t.Run("split_subject_tool_code_fence_suppressed", func(t *testing.T) {
		var emitted strings.Builder
		guard := NewStudentStreamGuard(SocraticGuardOptions{
			Role:          "student",
			Locale:        "zh-CN",
			ScaffoldStage: "plan",
			Subject:       "物理",
			UserID:        "stu_fence_tool",
		}, nil, func(delta string) {
			emitted.WriteString(delta)
		})

		chunks := []string{
			"我们先打开电路实验台观察电流变化。",
			"`",
			"``sub",
			"ject_tool\n",
			`{"tool_id":"circuit-lab","initial_state":{"preset":"series"}}`,
			"\n``",
			"`",
			"你能说说串联电路中各处电流有什么特点吗？",
		}
		for _, ch := range chunks {
			guard.Push(ch)
		}
		finalReply := guard.Finalize(strings.Join(chunks, ""))

		if guard.Triggered() {
			t.Fatalf("expected subject_tool code fence not to trigger code-solution rewrite")
		}
		got := emitted.String()
		if strings.Contains(got, "subject_tool") || strings.Contains(got, "circuit-lab") || strings.Contains(got, "```") {
			t.Fatalf("subject_tool code fence leaked to stream: %q", got)
		}
		want := "我们先打开电路实验台观察电流变化。你能说说串联电路中各处电流有什么特点吗？"
		if got != want || finalReply != want {
			t.Fatalf("unexpected stream/final text:\ngot:   %q\nfinal: %q\nwant:  %q", got, finalReply, want)
		}
	})

	t.Run("oversized_unclosed_subject_tool_block_truncated_safely", func(t *testing.T) {
		var emitted strings.Builder
		guard := NewStudentStreamGuard(SocraticGuardOptions{
			Role:          "student",
			Locale:        "zh-CN",
			ScaffoldStage: "plan",
			Subject:       "数学",
			UserID:        "stu_tool_overflow",
		}, nil, func(delta string) {
			emitted.WriteString(delta)
		})

		guard.Push("先一起分析题意。")
		guard.Push("<subject_tool>")
		for range 30 {
			guard.Push(strings.Repeat("a", 100))
		}
		finalReply := guard.Finalize("先一起分析题意。")

		if guard.subjectToolBuf.Len() > len(subjectToolCloseTag) {
			t.Fatalf("expected oversized subject_tool buffer to be truncated, got len=%d", guard.subjectToolBuf.Len())
		}
		if strings.Contains(emitted.String(), "aaaa") || strings.Contains(emitted.String(), "<subject_tool") {
			t.Fatalf("oversized unclosed subject_tool leaked to stream: %q", emitted.String())
		}
		if emitted.String() != "先一起分析题意。" || finalReply != "先一起分析题意。" {
			t.Fatalf("unexpected output after oversized subject_tool truncation: emitted=%q final=%q", emitted.String(), finalReply)
		}
	})
}

func TestStudentStreamGuard_HoldsLongLatexPast220RunesUntilClosed(t *testing.T) {
	var emitted strings.Builder
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "数学",
		UserID:        "stu_long_latex",
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	// 构造超过 220 字符（约 260 字符）的未闭合 $$... 推导
	longBody := "$$" + strings.Repeat("x + 1 = ", 32) // 2 + 256 = 258 runes
	guard.Push(longBody[:130])
	guard.Push(longBody[130:])
	if emitted.Len() != 0 {
		t.Fatalf("unclosed LaTeX past 220 runes must NOT flush before closing delimiter, got: %q", emitted.String())
	}

	// 闭合时包含 \boxed{42}，立即触发防泄题改写
	guard.Push(`\boxed{42}$$`)
	finalReply := guard.Finalize(longBody + `\boxed{42}$$`)

	if !guard.Triggered() {
		t.Fatalf("expected StudentStreamGuard to trigger on closed long LaTeX boxed leak")
	}
	if strings.Contains(emitted.String(), `\boxed`) || strings.Contains(emitted.String(), "42") || strings.Contains(emitted.String(), "x + 1") {
		t.Fatalf("long LaTeX leak was emitted to stream: %q", emitted.String())
	}
	if emitted.String() != finalReply || finalReply != guard.SafeFinish() {
		t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
}

func TestStudentStreamGuard_RewritesOverflowUnclosedLatex(t *testing.T) {
	var emitted strings.Builder
	var events []GuardrailEventRecord
	guard := NewStudentStreamGuard(SocraticGuardOptions{
		Role:          "student",
		Locale:        "zh-CN",
		ScaffoldStage: "derive",
		Subject:       "数学",
		UserID:        "stu_latex_overflow",
		OnGuardrailEvent: func(_ context.Context, ev GuardrailEventRecord) {
			events = append(events, ev)
		},
	}, nil, func(delta string) {
		emitted.WriteString(delta)
	})

	guard.Push("$$")
	for range 13 {
		guard.Push(strings.Repeat("a + b + c ", 5)) // 50 runes per push -> 650 runes total
	}
	finalReply := guard.Finalize("$$" + strings.Repeat("a + b + c ", 65))

	if !guard.Triggered() {
		t.Fatalf("expected unclosed LaTeX exceeding 600 runes to trigger rewrite")
	}
	if strings.Contains(emitted.String(), "a + b + c") || strings.Contains(emitted.String(), "$$") {
		t.Fatalf("overflowed unclosed LaTeX leaked raw content to stream: %q", emitted.String())
	}
	if emitted.String() != finalReply || finalReply != guard.SafeFinish() {
		t.Fatalf("streamed output and final reply diverged:\nstream: %q\nfinal:  %q", emitted.String(), finalReply)
	}
	foundRule := false
	for _, ev := range events {
		if ev.RuleHit == "unclosed_latex_buffer_overflow" {
			foundRule = true
			break
		}
	}
	if !foundRule {
		t.Fatalf("expected guardrail event with RuleHit=unclosed_latex_buffer_overflow, got %+v", events)
	}
}
