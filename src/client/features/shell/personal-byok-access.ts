import type { UserRole } from "@shared/types";

/**
 * 默认仅向校级管理员开放个人 BYOK 模型密钥配置，减轻一线教师与学生/家长的心智负担。
 */
export function canRoleConfigurePersonalByok(role?: UserRole | string): boolean {
  return role === "admin";
}
