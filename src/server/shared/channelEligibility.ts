/**
 * 通道准入的「账号状态」口径，路由候选准入与后台刷新共用同一套判断。
 *
 * 令牌通道（`channel.tokenId` 指向 account_tokens 里的一枚令牌）里令牌本身就是秘钥：
 * 只要令牌可用、站点没停用，账号会话是否 expired 并不决定这条通道能不能出流。
 * 其它通道依赖账号会话，必须 active。把这段口径钉在一个地方，避免路由、刷新、
 * 页面各写一份 `if (status === 'active')` 然后逐渐漂移。
 */

/** 通道是否由某枚 API 令牌承载（显式令牌通道）。 */
export function isExplicitTokenChannel(channel: { tokenId?: number | null } | null | undefined): boolean {
  const tokenId = channel?.tokenId;
  return typeof tokenId === 'number' && tokenId > 0;
}

/**
 * 账号状态是否让通道不可用：返回不可用原因（`账号状态=expired`），可用时返回 null。
 *
 * - 显式令牌通道：只排除 `disabled`（账号被停用等于整条链路停用），expired 放行。
 * - 其它通道：要求 `active`。
 */
export function resolveAccountStatusEligibilityReason(input: {
  accountStatus: string | null | undefined;
  explicitTokenChannel: boolean;
}): string | null {
  const status = (input.accountStatus ?? '').trim();
  if (!status) return null;
  if (input.explicitTokenChannel) return status === 'disabled' ? `账号状态=${status}` : null;
  return status === 'active' ? null : `账号状态=${status}`;
}

/** 令牌通道里「账号被停用」以外的状态都不算阻塞；后台刷新用它决定是否跳过账号。 */
export function isTokenChannelAccountUsable(accountStatus: string | null | undefined): boolean {
  return (accountStatus ?? '').trim() !== 'disabled';
}
