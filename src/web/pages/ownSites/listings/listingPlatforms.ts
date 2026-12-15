import { tr } from '../../../i18n.js';

// 仅声明适配器支持单令牌创建的平台，未知平台不提供写入口。
const CHANNEL_TYPES = [
  { label: 'OpenAI', value: '1' },
  { label: 'Anthropic', value: '14' },
  { label: 'Gemini', value: '24' },
];

export function listingPlatform(platform: string) {
  switch (platform) {
    case 'new-api':
      return {
        account: false,
        resource: tr('独立渠道'),
        groups: tr('本站投放组名称'),
        protocol: tr('渠道类型'),
        options: CHANNEL_TYPES,
        effect: tr('新渠道以停用状态创建。请核对配置后，再到本站渠道单独启用。'),
      };
    case 'sub2api':
      return {
        account: true,
        resource: tr('独立账号'),
        groups: tr('本站投放组 ID'),
        protocol: tr('账号平台'),
        options: CHANNEL_TYPES.map(({ label }) => ({ label, value: label.toLowerCase() })),
        effect: tr('新账号创建即可能接流量。如需先停用再验证，请取消本次操作。'),
      };
    default:
      return null;
  }
}

export type ListingPlatform = NonNullable<ReturnType<typeof listingPlatform>>;
