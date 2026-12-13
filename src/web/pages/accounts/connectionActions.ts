/**
 * 连接行操作模型：每行恰好一个主操作，其余动作收进溢出菜单。
 *
 * 背景见 docs/plans/2026-12-13-connection-write-paths-redesign.md §3.3.1。
 * 三个入口（添加/编辑/重新绑定）过去各自决定按钮可见性，桌面与移动端因此长出
 * 三套互相矛盾的规则；这里把判定收敛成一个纯函数，页面只负责渲染与执行。
 */

export type ConnectionActionKey =
  | "edit"
  | "repair"
  | "models"
  | "refreshBalance"
  | "checkin"
  | "pin"
  | "moveUp"
  | "moveDown"
  | "delete";

export type ConnectionActionTone = "primary" | "info" | "warning" | "danger";

export interface ConnectionAction {
  key: ConnectionActionKey;
  label: string;
  tone: ConnectionActionTone;
}

export interface ConnectionActionInput {
  status: string;
  authRecoveryState?: string | null;
  proxyOnly: boolean;
  canRefreshBalance: boolean;
  canCheckin: boolean;
  isPinned: boolean;
  customSort: boolean;
}

export interface ConnectionActionPlan {
  primary: ConnectionAction;
  overflow: ConnectionAction[];
}

/** 连接是否需要「修复」（重新授权/重新绑定）。proxyOnly 连接没有可修复的会话。 */
export function needsConnectionRepair(input: {
  status: string;
  authRecoveryState?: string | null;
  proxyOnly: boolean;
}): boolean {
  if (input.proxyOnly) {
    return false;
  }
  return input.status === "expired" || input.authRecoveryState === "action_required";
}

export function resolveConnectionActions(
  input: ConnectionActionInput,
): ConnectionActionPlan {
  const repair = needsConnectionRepair(input);
  const primary: ConnectionAction = repair
    ? { key: "repair", label: "修复连接", tone: "warning" }
    : { key: "edit", label: "编辑", tone: "info" };

  const overflow: ConnectionAction[] = [
    { key: "models", label: "模型", tone: "info" },
  ];
  if (input.canRefreshBalance) {
    overflow.push({ key: "refreshBalance", label: "刷新", tone: "primary" });
  }
  if (input.canCheckin) {
    overflow.push({ key: "checkin", label: "签到", tone: "warning" });
  }
  overflow.push({
    key: "pin",
    label: input.isPinned ? "取消置顶" : "置顶",
    tone: input.isPinned ? "warning" : "primary",
  });
  if (input.customSort) {
    overflow.push({ key: "moveUp", label: "上移", tone: "primary" });
    overflow.push({ key: "moveDown", label: "下移", tone: "primary" });
  }
  if (repair) {
    overflow.push({ key: "edit", label: "编辑", tone: "info" });
  }
  overflow.push({ key: "delete", label: "删除", tone: "danger" });

  return { primary, overflow };
}

/** 行操作在执行中时使用的 actionLoading key。 */
export function connectionActionLoadingKey(
  accountId: string,
  key: ConnectionActionKey,
): string | null {
  switch (key) {
    case "pin":
      return `pin-toggle-${accountId}`;
    case "moveUp":
    case "moveDown":
      return `reorder-${accountId}`;
    case "refreshBalance":
      return `refresh-${accountId}`;
    case "checkin":
      return `checkin-${accountId}`;
    case "models":
      return `models-${accountId}`;
    case "delete":
      return `delete-${accountId}`;
    default:
      return null;
  }
}
