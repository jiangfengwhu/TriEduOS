import type { Locale } from "../i18n/types";

const SUBJECT_ZH_TO_EN: Record<string, string> = {
  语文: "Chinese",
  数学: "Mathematics",
  英语: "English",
  物理: "Physics",
  化学: "Chemistry",
  生物: "Biology",
  历史: "History",
  地理: "Geography",
  道德与法治: "Ethics & Law",
  思想政治: "Politics",
  政治: "Politics",
  科学: "Science",
  信息技术: "Information Technology",
  音乐: "Music",
  美术: "Art",
  体育: "Physical Education",
  综合: "General",
};

const SUBJECT_EN_TO_ZH: Record<string, string> = {
  chinese: "语文",
  math: "数学",
  mathematics: "数学",
  english: "英语",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  history: "历史",
  geography: "地理",
  "ethics & law": "道德与法治",
  politics: "政治",
  science: "科学",
  "information technology": "信息技术",
  music: "音乐",
  art: "美术",
  "physical education": "体育",
  general: "综合",
};

/**
 * Localize bilingual subject strings stored as "数学 / Mathematics" or single-language K12 subjects.
 */
export function localizeSubjectName(raw: string | undefined | null, locale: Locale): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return locale === "en" ? parts[1] : parts[0];
  }
  const single = parts[0] ?? trimmed;
  if (locale === "en") {
    return SUBJECT_ZH_TO_EN[single] ?? single;
  }
  return SUBJECT_EN_TO_ZH[single.toLowerCase()] ?? single;
}
