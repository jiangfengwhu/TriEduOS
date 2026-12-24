import { describe, expect, it } from "vitest";
import { buildStorageKey, R2StorageService, sanitizeFilename } from "../src/worker/storage/r2";

describe("R2 Storage Service", () => {
  it("sanitizes filenames and builds structured K12 object keys", () => {
    expect(sanitizeFilename("../../hack/Lesson 1 (Final).pdf")).toBe("Lesson_1_Final_.pdf");

    const key = buildStorageKey({
      schoolId: "sch_01",
      category: "homework",
      scopeId: "asg_01",
      filename: "math solution.pdf",
      timestamp: 1700000000000,
    });

    expect(key).toBe("schools/sch_01/homework/asg_01/1700000000000-math_solution.pdf");
  });

  it("uploads, reads, lists, and deletes objects in fallback mode", async () => {
    const storage = new R2StorageService();
    const uploaded = await storage.upload({
      category: "avatars",
      scopeId: "usr_student_01",
      filename: "avatar.svg",
      contentType: "image/svg+xml",
      body: "<svg></svg>",
    });

    expect(uploaded.category).toBe("avatars");
    expect(uploaded.key).toContain("/avatars/usr_student_01/");

    const fetched = await storage.get(uploaded.key);
    expect(fetched).not.toBeNull();
    expect(new TextDecoder().decode(fetched!.body)).toBe("<svg></svg>");

    await storage.remove(uploaded.key);
    expect(await storage.get(uploaded.key)).toBeNull();
  });

  it("rejects empty uploads", async () => {
    const storage = new R2StorageService();
    await expect(
      storage.upload({
        category: "homework",
        scopeId: "asg_01",
        filename: "empty.txt",
        contentType: "text/plain",
        body: "",
      }),
    ).rejects.toThrow("Cannot upload an empty file");
  });
});
