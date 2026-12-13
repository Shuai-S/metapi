/** 连接方式的单一词汇来源：添加卡片、行徽章与弹层标题都从这里取词。 */
export type ConnectionKind = "token" | "login" | "apikey";

export interface ConnectionKindCard {
  kind: ConnectionKind;
  title: string;
  badge: string;
  description: string;
}

/** 添加连接第一步的三张互斥卡片（对应 D4）。 */
export const CONNECTION_KIND_CARDS: readonly ConnectionKindCard[] = [
  {
    kind: "token",
    title: "会话令牌",
    badge: "Session Token",
    description: "粘贴上游系统访问令牌或浏览器 Cookie，适合已经有令牌的场景。",
  },
  {
    kind: "login",
    title: "账号密码登录",
    badge: "Password",
    description: "保存账号密码，由平台登录换取令牌，并在过期时自动续期。",
  },
  {
    kind: "apikey",
    title: "API Key",
    badge: "API Token",
    description: "上游模型调用凭证，仅用于代理转发，不续期、不签到。",
  },
];

export const ADD_PANEL_TITLE: Record<ConnectionKind, string> = {
  token: "添加 Session 连接",
  login: "账号密码登录",
  apikey: "添加 API Token 连接",
};
