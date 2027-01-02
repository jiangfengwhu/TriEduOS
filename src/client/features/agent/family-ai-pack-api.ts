import { requestJson } from "@/lib/api";
import type { FamilyAIPackRecord } from "@/lib/ai-governance-api";

/** 家长取消待支付状态的家庭 AI 加量包订单（严格限制仅家长角色可调用）。 */
export function cancelFamilyAIPack(
  packId: string,
): Promise<{ pack: FamilyAIPackRecord }> {
  return requestJson<{ pack: FamilyAIPackRecord }>(
    `/ai/family-packs/${encodeURIComponent(packId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}
