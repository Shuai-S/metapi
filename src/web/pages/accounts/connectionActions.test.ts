import { describe, expect, it } from "vitest";
import {
  connectionActionLoadingKey,
  needsConnectionRepair,
  resolveConnectionActions,
  type ConnectionActionInput,
} from "./connectionActions.js";

const base: ConnectionActionInput = {
  status: "active",
  authRecoveryState: null,
  proxyOnly: false,
  canRefreshBalance: true,
  canCheckin: true,
  isPinned: false,
  customSort: false,
};

describe("needsConnectionRepair", () => {
  it("过期或需人工授权时需要修复", () => {
    expect(needsConnectionRepair({ status: "expired", proxyOnly: false })).toBe(true);
    expect(
      needsConnectionRepair({
        status: "active",
        authRecoveryState: "action_required",
        proxyOnly: false,
      }),
    ).toBe(true);
  });

  it("proxyOnly 连接永不出现修复入口", () => {
    expect(
      needsConnectionRepair({
        status: "expired",
        authRecoveryState: "action_required",
        proxyOnly: true,
      }),
    ).toBe(false);
  });
});

describe("resolveConnectionActions", () => {
  it("正常连接的主操作是编辑，且编辑不重复出现在溢出菜单", () => {
    const plan = resolveConnectionActions(base);
    expect(plan.primary).toEqual({ key: "edit", label: "编辑", tone: "info" });
    expect(plan.overflow.some((item) => item.key === "edit")).toBe(false);
  });

  it("异常连接的主操作是修复连接，编辑降级到溢出菜单", () => {
    const plan = resolveConnectionActions({
      ...base,
      status: "expired",
      authRecoveryState: "action_required",
    });
    expect(plan.primary).toEqual({
      key: "repair",
      label: "修复连接",
      tone: "warning",
    });
    expect(plan.overflow.map((item) => item.key)).toContain("edit");
  });

  it("能力开关决定溢出项，删除永远在最后", () => {
    const plan = resolveConnectionActions({
      ...base,
      canRefreshBalance: false,
      canCheckin: false,
    });
    const keys = plan.overflow.map((item) => item.key);
    expect(keys).not.toContain("refreshBalance");
    expect(keys).not.toContain("checkin");
    expect(keys[keys.length - 1]).toBe("delete");
  });

  it("自定义排序时保留上下移动，置顶文案随状态变化", () => {
    const plan = resolveConnectionActions({
      ...base,
      customSort: true,
      isPinned: true,
    });
    const keys = plan.overflow.map((item) => item.key);
    expect(keys).toContain("moveUp");
    expect(keys).toContain("moveDown");
    expect(
      plan.overflow.find((item) => item.key === "pin")?.label,
    ).toBe("取消置顶");
  });

  it("proxyOnly 连接不出现签到与修复", () => {
    const plan = resolveConnectionActions({
      ...base,
      proxyOnly: true,
      status: "expired",
      canCheckin: false,
    });
    expect(plan.primary.key).toBe("edit");
    expect(plan.overflow.map((item) => item.key)).not.toContain("checkin");
  });
});

describe("connectionActionLoadingKey", () => {
  it("按动作映射到 actionLoading key", () => {
    expect(connectionActionLoadingKey("a1", "pin")).toBe("pin-toggle-a1");
    expect(connectionActionLoadingKey("a1", "moveUp")).toBe("reorder-a1");
    expect(connectionActionLoadingKey("a1", "refreshBalance")).toBe("refresh-a1");
    expect(connectionActionLoadingKey("a1", "edit")).toBeNull();
  });
});
