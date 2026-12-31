import { describe, expect, it } from "vitest";
import { pinyin } from "pinyin-pro";
import {
  BOS_ID,
  EOS_ID,
  GROUP_END_PHONEMES,
  PAD_ID,
  PHONEME_TO_ID,
  cleanTextForTts,
  normalizeChineseNumbers,
  normalizePinyinSyllable,
  numberToChinese,
  phonemesToIds,
  phonemizeChineseSentence,
  phonemizeChineseText,
  shouldUsePiperForText,
  splitInitialFinalTone,
  splitIntoSentences,
} from "@/lib/tts/chinese-phonemizer";

const pinyinConverter = (sentence: string): string[] =>
  pinyin(sentence, {
    toneType: "num",
    type: "array",
    v: true,
    nonZh: "consecutive",
  });

describe("Piper Chinese Pinyin Phonemizer (zh_CN-xiao_ya-medium)", () => {
  describe("1. OHF-Voice/piper1-gpl 官方测试用例对照", () => {
    it("严格匹配官方用例「卡尔普陪外孙玩滑梯。」的音素切分与分组 Padding ID 序列", () => {
      const sentences = phonemizeChineseText("卡尔普陪外孙玩滑梯。", pinyinConverter);
      expect(sentences).toEqual([
        [
          "k",
          "a",
          "3",
          "Ø",
          "er",
          "3",
          "p",
          "u",
          "3",
          "p",
          "ei",
          "2",
          "w",
          "ai",
          "4",
          "s",
          "un",
          "1",
          "w",
          "an",
          "2",
          "h",
          "ua",
          "2",
          "t",
          "i",
          "1",
          "。",
        ],
      ]);

      // Exact expected IDs from OHF-Voice/piper1-gpl tests/test_chinese_phonemizer.py
      expect(phonemesToIds(sentences[0])).toEqual([
        BOS_ID,
        // k a 3
        13,
        27,
        66,
        PAD_ID,
        // Ø er 3
        3,
        62,
        66,
        PAD_ID,
        // p u 3
        5,
        49,
        66,
        PAD_ID,
        // p ei 2
        5,
        31,
        65,
        PAD_ID,
        // w ai 4
        26,
        30,
        67,
        PAD_ID,
        // s un 1
        24,
        55,
        64,
        PAD_ID,
        // w an 2
        26,
        34,
        65,
        PAD_ID,
        // h ua 2
        14,
        50,
        65,
        PAD_ID,
        // t i 1
        9,
        39,
        64,
        PAD_ID,
        // 。
        69,
        PAD_ID,
        EOS_ID,
      ]);
    });

    it("分组 Padding 规则：BOS 后不插 PAD，仅在 GROUP_END_PHONEMES（声调 1-5 与停顿标点/空格）后插 0，以 EOS 结尾", () => {
      const ids = phonemesToIds(["n", "i", "3", "，", "h", "ao", "3", "！"]);
      expect(ids[0]).toBe(BOS_ID);
      // No PAD immediately after BOS
      expect(ids[1]).toBe(10); // n
      expect(ids[2]).toBe(39); // i
      expect(ids[3]).toBe(66); // 3
      expect(ids[4]).toBe(PAD_ID); // PAD after tone 3
      expect(ids[5]).toBe(72); // ，
      expect(ids[6]).toBe(PAD_ID); // PAD after short pause
      expect(ids[7]).toBe(14); // h
      expect(ids[8]).toBe(32); // ao
      expect(ids[9]).toBe(66); // 3
      expect(ids[10]).toBe(PAD_ID); // PAD after tone 3
      expect(ids[11]).toBe(71); // ！
      expect(ids[12]).toBe(PAD_ID); // PAD after long pause
      expect(ids[13]).toBe(EOS_ID);

      expect(GROUP_END_PHONEMES.has("5")).toBe(true);
      expect(GROUP_END_PHONEMES.has(" ")).toBe(true);
      expect(GROUP_END_PHONEMES.has("n")).toBe(false);
      expect(GROUP_END_PHONEMES.has("Ø")).toBe(false);
    });
  });

  describe("2. 拼音声母/零声母/韵母/声调与 ü -> v 归一化", () => {
    it("正确归一化 ü/u: 家族为 v/ve/van/vn，并将轻声 0 或省略声调归一化为 5", () => {
      expect(normalizePinyinSyllable("nu:3")).toBe("nv3");
      expect(normalizePinyinSyllable("nü3")).toBe("nv3");
      expect(normalizePinyinSyllable("lu:e4")).toBe("lve4");
      expect(normalizePinyinSyllable("ju:an3")).toBe("jvan3");
      expect(normalizePinyinSyllable("ju:n3")).toBe("jvn3");
      expect(normalizePinyinSyllable("de0")).toBe("de5");
      expect(normalizePinyinSyllable("ma")).toBe("ma5");
      expect(normalizePinyinSyllable("ng4")).toBe("en4");
    });

    it("正确切分声母（zh/ch/sh 优先于 z/c/s）、零声母 Ø、韵母与声调", () => {
      expect(splitInitialFinalTone("zhang1")).toEqual(["zh", "ang", "1"]);
      expect(splitInitialFinalTone("chuan2")).toEqual(["ch", "uan", "2"]);
      expect(splitInitialFinalTone("shui3")).toEqual(["sh", "ui", "3"]);
      expect(splitInitialFinalTone("ai4")).toEqual(["Ø", "ai", "4"]);
      expect(splitInitialFinalTone("er2")).toEqual(["Ø", "er", "2"]);
      expect(splitInitialFinalTone("nv3")).toEqual(["n", "v", "3"]);
      expect(splitInitialFinalTone("lve4")).toEqual(["l", "ve", "4"]);
      expect(splitInitialFinalTone("de0")).toEqual(["d", "e", "5"]);
    });

    it("女/绿/略/轻声「的了吗」/零声母「啊安欧儿」全部映射到有效 phoneme IDs", () => {
      const phonemes = phonemizeChineseSentence("女绿略的了吗啊安欧儿。", pinyinConverter);
      expect(phonemes).toContain("v");
      expect(phonemes).toContain("ve");
      expect(phonemes).toContain("5");
      expect(phonemes).toContain("Ø");
      for (const p of phonemes) {
        expect(PHONEME_TO_ID[p]).toBeDefined();
      }
      const ids = phonemesToIds(phonemes);
      expect(ids[0]).toBe(BOS_ID);
      expect(ids[ids.length - 1]).toBe(EOS_ID);
    });
  });

  describe("3. 数字、温度、百分比、千分位与 Markdown/LaTeX 文本规范化", () => {
    it("正确转换整数、负数、小数为中文读法", () => {
      expect(numberToChinese("0")).toBe("零");
      expect(numberToChinese("10")).toBe("十");
      expect(numberToChinese("15")).toBe("十五");
      expect(numberToChinese("45")).toBe("四十五");
      expect(numberToChinese("123")).toBe("一百二十三");
      expect(numberToChinese("1005")).toBe("一千零五");
      expect(numberToChinese("3000")).toBe("三千");
      expect(numberToChinese("3498")).toBe("三千四百九十八");
      expect(numberToChinese("-5")).toBe("负五");
      expect(numberToChinese("-12")).toBe("负十二");
      expect(numberToChinese("12.5")).toBe("十二点五");
      expect(numberToChinese("7.89")).toBe("七点八九");
    });

    it("正确规范化温度、百分比、千分位与连字符范围", () => {
      expect(normalizeChineseNumbers("今天室外-7°C，明天7.5℃。")).toBe(
        "今天室外零下七度，明天七点五度。",
      );
      expect(normalizeChineseNumbers("零下测试：−5℃。")).toBe("零下测试：零下五度。");
      expect(normalizeChineseNumbers("总共是98.76%，增长77％。")).toBe(
        "总共是百分之九十八点七六，增长百分之七十七。",
      );
      expect(normalizeChineseNumbers("共有1,250名学生，需要3-5天。")).toBe(
        "共有一千二百五十名学生，需要三—五天。",
      );
    });

    it("数字文本与对应中文词文本产生一致的音素序列（对照 piper1-gpl 参数化测试）", () => {
      const pairs: Array<[string, string]> = [
        ["我有123个苹果。", "我有一百二十三个苹果。"],
        ["他住在45楼，旁边是7号房间。", "他住在四十五楼，旁边是七号房间。"],
        ["今天室外温度是-5度。", "今天室外温度是负五度。"],
        ["这个房间面积是12.5平方米。", "这个房间面积是十二点五平方米。"],
        ["他跑了3000米，花了15分钟。", "他跑了三千米，花了十五分钟。"],
        ["总共是98.76%，差不多。", "总共是百分之九十八点七六，差不多。"],
        ["前面有0个人，后面有10个人。", "前面有零个人，后面有十个人。"],
      ];

      for (const [numText, wordText] of pairs) {
        expect(phonemizeChineseText(numText, pinyinConverter)).toEqual(
          phonemizeChineseText(wordText, pinyinConverter),
        );
      }
    });

    it("清理 Markdown、LaTeX 公式与中英文引号", () => {
      const raw =
        '### **勾股定理**\n在直角三角形中，$a^2 + b^2 = c^2$，即“两直角边平方和等于斜边平方”。例如 $\\frac{1}{2} \\times 4 = 2$，详见[教材](https://example.com)。';
      const cleaned = cleanTextForTts(raw);
      expect(cleaned).not.toContain("###");
      expect(cleaned).not.toContain("**");
      expect(cleaned).not.toContain("$");
      expect(cleaned).not.toContain("https://example.com");
      expect(cleaned).not.toContain("“");
      expect(cleaned).toContain("勾股定理");
      expect(cleaned).toContain("2分之1 乘以 4 = 2");
      expect(cleaned).toContain("教材");
    });

    it("按句切分长文本并准确区分中文与纯英文片段", () => {
      expect(shouldUsePiperForText("你好，同学！")).toBe(true);
      expect(shouldUsePiperForText("Hello world, this is English only.")).toBe(false);
      expect(splitIntoSentences("第一句。第二句！第三句？")).toEqual([
        "第一句。",
        "第二句！",
        "第三句？",
      ]);
    });
  });
});
