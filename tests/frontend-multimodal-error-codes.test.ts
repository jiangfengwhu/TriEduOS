import { describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  API_ERROR_CODE_SET,
  type ApiErrorCode,
} from "../src/shared/error-codes";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import { ApiError } from "../src/client/lib/api";
import { getLocalizedErrorMessage } from "../src/client/lib/errors";

const MULTIMODAL_AND_STORAGE_CODES: readonly ApiErrorCode[] = [
  "SCANNED_PDF_NEEDS_IMAGE",
  "DOCUMENT_PARSE_FAILED",
  "VISION_REQUEST_FAILED",
  "VISION_NOT_CONFIGURED",
  "VISION_TIMEOUT",
  "IMAGE_TOO_LARGE",
  "STORAGE_UNAVAILABLE",
] as const;

describe("多模态 AI 批改与存储错误码双语映射", () => {
  it("所有多模态与存储错误码均已注册于 API_ERROR_CODES 并与中英词典 1:1 对齐", () => {
    const expectedKeys = [...API_ERROR_CODES].sort();
    const zhKeys = Object.keys(zhCN.errors).sort();
    const enKeys = Object.keys(en.errors).sort();

    expect(zhKeys).toEqual(expectedKeys);
    expect(enKeys).toEqual(expectedKeys);

    for (const code of MULTIMODAL_AND_STORAGE_CODES) {
      expect(API_ERROR_CODE_SET.has(code)).toBe(true);
      expect(zhCN.errors[code].trim().length).toBeGreaterThan(0);
      expect(en.errors[code].trim().length).toBeGreaterThan(0);
    }
  });

  it("getLocalizedErrorMessage 能根据错误码返回对应的中英文用户友好提示", () => {
    for (const code of MULTIMODAL_AND_STORAGE_CODES) {
      const apiErr = new ApiError(422, "raw backend message", code);
      expect(getLocalizedErrorMessage(apiErr, zhCN)).toBe(zhCN.errors[code]);
      expect(getLocalizedErrorMessage(apiErr, en)).toBe(en.errors[code]);
    }

    expect(zhCN.errors.SCANNED_PDF_NEEDS_IMAGE).toContain("PDF");
    expect(en.errors.SCANNED_PDF_NEEDS_IMAGE).toContain("PDF");
    expect(zhCN.errors.DOCUMENT_PARSE_FAILED).toContain("解析");
    expect(en.errors.DOCUMENT_PARSE_FAILED.toLowerCase()).toContain("parse");
    expect(zhCN.errors.VISION_REQUEST_FAILED).toContain("视觉");
    expect(en.errors.VISION_REQUEST_FAILED.toLowerCase()).toContain("vision");
    expect(zhCN.errors.STORAGE_UNAVAILABLE).toContain("存储");
    expect(en.errors.STORAGE_UNAVAILABLE.toLowerCase()).toContain("storage");
  });
});
