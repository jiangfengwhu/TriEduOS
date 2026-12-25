import { describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  classifyForgotPasswordError,
  extractResetTokenFromLocation,
  stripResetTokenFromURL,
} from "../src/client/lib/account-recovery";
import { ApiError } from "../src/client/lib/api";
import { getLocalizedErrorMessage } from "../src/client/lib/errors";

describe("Multi-channel Account Recovery: Honest Degradation & Error Mapping", () => {
  it("classifies MAIL_SERVICE_UNCONFIGURED as degraded amber warning (zh-CN & en)", () => {
    const err = new ApiError(
      503,
      "Self-service email password recovery is currently unavailable.",
      "MAIL_SERVICE_UNCONFIGURED",
    );

    const zhResult = classifyForgotPasswordError(err, zhCN);
    expect(zhResult.kind).toBe("degraded");
    expect(zhResult.code).toBe("MAIL_SERVICE_UNCONFIGURED");
    expect(zhResult.message).toBe(zhCN.errors.MAIL_SERVICE_UNCONFIGURED);
    expect(zhResult.message).not.toContain("已发送");

    const enResult = classifyForgotPasswordError(err, en);
    expect(enResult.kind).toBe("degraded");
    expect(enResult.code).toBe("MAIL_SERVICE_UNCONFIGURED");
    expect(enResult.message).toBe(en.errors.MAIL_SERVICE_UNCONFIGURED);
    expect(enResult.message.toLowerCase()).not.toContain("have been sent");
  });

  it("classifies MAIL_DELIVERY_FAILED as degraded amber warning", () => {
    const err = new ApiError(503, "Delivery failed", "MAIL_DELIVERY_FAILED");

    const zhResult = classifyForgotPasswordError(err, zhCN);
    expect(zhResult.kind).toBe("degraded");
    expect(zhResult.code).toBe("MAIL_DELIVERY_FAILED");
    expect(zhResult.message).toBe(zhCN.errors.MAIL_DELIVERY_FAILED);

    const enResult = classifyForgotPasswordError(err, en);
    expect(enResult.kind).toBe("degraded");
    expect(enResult.code).toBe("MAIL_DELIVERY_FAILED");
    expect(enResult.message).toBe(en.errors.MAIL_DELIVERY_FAILED);
  });

  it("classifies rate limit and validation errors as standard error alerts", () => {
    const rateLimited = new ApiError(429, "Too many requests", "RATE_LIMITED");
    const invalidEmail = new ApiError(400, "Invalid email", "INVALID_EMAIL");

    expect(classifyForgotPasswordError(rateLimited, zhCN)).toEqual({
      kind: "error",
      code: "RATE_LIMITED",
      message: zhCN.errors.RATE_LIMITED,
    });
    expect(classifyForgotPasswordError(invalidEmail, en)).toEqual({
      kind: "error",
      code: "INVALID_EMAIL",
      message: en.errors.INVALID_EMAIL,
    });
  });

  it("maps new mail error codes directly via getLocalizedErrorMessage", () => {
    expect(
      getLocalizedErrorMessage(new ApiError(503, "unconfigured", "MAIL_SERVICE_UNCONFIGURED"), zhCN),
    ).toBe(zhCN.errors.MAIL_SERVICE_UNCONFIGURED);
    expect(
      getLocalizedErrorMessage(new ApiError(503, "failed", "MAIL_DELIVERY_FAILED"), en),
    ).toBe(en.errors.MAIL_DELIVERY_FAILED);
  });

  it("provides clear bilingual copy for degraded recovery and teacher delegated reset modal", () => {
    expect(zhCN.auth.forgotPasswordDegradedTitle).toContain("暂不可用");
    expect(zhCN.auth.forgotPasswordDegradedHint).toContain("教师");
    expect(zhCN.auth.forgotPasswordUseTokenCta).toContain("重置口令");

    expect(en.auth.forgotPasswordDegradedTitle.toLowerCase()).toContain("unavailable");
    expect(en.auth.forgotPasswordDegradedHint.toLowerCase()).toContain("teacher");
    expect(en.auth.forgotPasswordUseTokenCta.toLowerCase()).toContain("reset token");

    expect(zhCN.teacher.rosterResetModalWarning).toContain("30 分钟");
    expect(zhCN.teacher.rosterResetModalWarning).toContain("仅展示一次");
    expect(en.teacher.rosterResetModalWarning).toContain("30 minutes");
    expect(en.teacher.rosterResetModalWarning.toLowerCase()).toContain("only once");
  });
});

describe("Password Reset Token Fragment Extraction & URL Sanitization", () => {
  it("extracts resetToken from URL fragment (#resetToken= and #token=)", () => {
    expect(
      extractResetTokenFromLocation({
        hash: "#resetToken=abc%2B123%3D",
        search: "",
      }),
    ).toBe("abc+123=");

    expect(
      extractResetTokenFromLocation({
        hash: "#token=frag_tok_456",
        search: "",
      }),
    ).toBe("frag_tok_456");
  });

  it("prefers URL fragment over legacy query string and falls back to query string when hash is absent", () => {
    expect(
      extractResetTokenFromLocation({
        hash: "#resetToken=from_hash",
        search: "?resetToken=from_query",
      }),
    ).toBe("from_hash");

    expect(
      extractResetTokenFromLocation({
        hash: "",
        search: "?resetToken=legacy_query_tok",
      }),
    ).toBe("legacy_query_tok");

    expect(extractResetTokenFromLocation({ hash: "", search: "" })).toBe("");
  });

  it("strips resetToken and token from both fragment and query string while preserving unrelated params", () => {
    expect(stripResetTokenFromURL("https://eduos.example.com/#resetToken=secret123")).toBe("/");
    expect(
      stripResetTokenFromURL("https://eduos.example.com/?lang=zh-CN&resetToken=secret123#foo=bar"),
    ).toBe("/?lang=zh-CN#foo=bar");
    expect(
      stripResetTokenFromURL("https://eduos.example.com/login?resetToken=q1#resetToken=h1&tab=reset"),
    ).toBe("/login#tab=reset");
    expect(stripResetTokenFromURL("https://eduos.example.com/?lang=en#section")).toBeNull();
  });
});
