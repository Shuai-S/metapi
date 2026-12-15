import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { zhToEnSupplemental } from './i18n.supplement.js';
import { enumTranslationContexts, type EnumTranslationContext } from './domain/enumTranslations';

export type Language = 'zh' | 'en';

const LANGUAGE_STORAGE_KEY = 'app_language';

const zhToEn: Record<string, string> = {
  '上游连接管理': 'Upstream connections',
  '账号连接管理': 'Account connections',
  '账号连接视图切换': 'Switch account connection view',
  '上游令牌管理': 'Upstream tokens',
  '上游分组查询': 'Upstream groups',
  '上游站点管理': 'Upstream sites',
  '自营站点': 'Own sites',
  '本站资源': 'Site resources',
  '本站资源分类': 'Site resource category',
  '本站渠道': 'Site channels',
  '本站账号': 'Site accounts',
  '账号名 / 平台 / 分组': 'Account name / platform / group',
  '搜索账号': 'Search accounts',
  '账号状态': 'Account status',
  '并发/优先级/倍率': 'Concurrency / priority / multiplier',
  '并发 / 优先级 / 倍率': 'Concurrency / priority / multiplier',
  '平台 / 类型': 'Platform / type',
  '不可调度': 'Not schedulable',
  '冷却': 'Cooldown',
  '冷却至': 'Cooling down until ',
  '已过期': 'Expired',
  '本站保存自营 sub2api 站点的账号快照与逐账号模型，并把账号关联到上游分组；上游删除的账号保留为缺失。': 'Account snapshots and per-account models for own sub2api sites are saved here and linked to upstream groups; accounts deleted upstream are kept as missing.',
  '本站保存自营 new-api 站点的渠道快照，并把渠道关联到上游分组；上游删除的渠道保留为缺失。': 'Channel snapshots for own new-api sites are saved here and linked to upstream groups; channels deleted upstream are kept as missing.',
  '还没有 sub2api 自营站点': 'No own sub2api site yet',
  '还没有 new-api 自营站点': 'No own new-api site yet',
  '本站账号来自 sub2api 站点；去自营站点添加 sub2api 站点后即可同步账号。': 'Site accounts come from sub2api sites. Add a sub2api own site to sync accounts.',
  '本站渠道来自 new-api 站点；去自营站点添加 new-api 站点后即可同步渠道。': 'Site channels come from new-api sites. Add a new-api own site to sync channels.',
  '筛选账号': 'Filter accounts',
  '加载资源…': 'Loading resources…',
  '没有匹配的账号快照': 'No matching account snapshots',
  '没有匹配的渠道快照': 'No matching channel snapshots',
  '先点「立即同步」拉取上游数据，或调整搜索与状态筛选。': 'Click Sync now to fetch upstream data, or adjust search and status filters.',
  '该站点还没有配置管理凭据，配置后才能同步资源。': 'This site has no admin credential yet. Configure one before syncing resources.',
  '加载资源详情失败，先展示列表数据': 'Failed to load resource details; showing list data',
  '刷新资源详情失败': 'Failed to refresh resource details',
  '资源分页': 'Resource pagination',
  '账号名': 'Account name',
  '账号': 'Account',

  // 自营站点页面
  '未关联': 'Not linked',
  '置信度': 'Confidence',
  '加载自营站点失败': 'Failed to load own sites',
  '同步完成': 'Sync completed',
  '新增': 'Created',
  '更新': 'Updated',
  '缺失': 'Missing',
  '关联': 'Links',
  '建议': 'Suggested',
  '孤立': 'Orphaned',
  '加载渠道详情失败，先展示列表数据': 'Failed to load channel details; showing list data',
  '刷新渠道详情失败': 'Failed to refresh channel details',
  '全部状态': 'All statuses',
  '渠道名 / 分组 / 模型': 'Channel name / group / model',
  '搜索渠道': 'Search channels',
  '渠道状态': 'Channel status',
  '同步中…': 'Syncing…',
  '立即同步': 'Sync now',
  '本站保存自营站点的渠道快照，并把渠道关联到上游分组；上游删除的渠道保留为缺失。': 'Channel snapshots for own sites are saved here and linked to upstream groups; channels deleted upstream are kept as missing.',
  '加载站点…': 'Loading sites…',
  '还没有自营站点': 'No own sites yet',
  '先到 站点管理 → 自营站点 添加站点并配置凭据。': 'Go to Site Management → Own Sites to add a site and configure a credential.',
  '去配置自营站点': 'Configure own sites',
  '最近同步：': 'Last synced: ',
  '该站点还没有配置管理凭据，配置后才能同步渠道。': 'This site has no admin credential yet. Configure one before syncing channels.',
  '去配置凭据': 'Configure credential',
  '筛选渠道': 'Filter channels',
  '重试': 'Retry',
  '加载渠道…': 'Loading channels…',
  '先点「立即同步」拉取上游渠道，或调整搜索与状态筛选。': 'Click "Sync now" to pull upstream channels, or adjust the search and status filters.',
  '渠道名': 'Channel name',
  '分组数': 'Groups',
  '关联上游分组': 'Upstream group links',
  '连续缺失': 'Missing for',
  '轮': 'rounds',
  '上游已删除': 'Deleted upstream',
  '查看详情': 'View details',
  '渠道分页': 'Channel pagination',
  '未配置': 'Not configured',
  '已验证': 'Verified',
  '失效': 'Invalid',
  '待验证': 'Unverified',
  '权限充足': 'Sufficient permissions',
  '权限受限': 'Limited permissions',
  '无权限': 'No permissions',
  '权限未探测': 'Permissions not probed',
  '重新探测权限': 'Re-probe permissions',
  '探测中…': 'Probing…',
  '权限探测完成': 'Permission probe completed',
  '权限探测失败': 'Permission probe failed',
  '账号读取': 'Account read',
  '用户读取': 'User read',
  '渠道读取': 'Channel read',
  '权限由服务端实测': 'Permissions are measured by the server',
  '保存后会自动探测账号、用户与渠道的只读权限；读不到的项会显示「权限受限」。': 'After saving, read-only access to accounts, users, and channels is probed; unavailable items are shown as "Limited permissions".',
  '全文权限 key': 'Full-access key',
  '上游未提供细粒度渠道权限，只能用 full-access admin key。': 'The upstream does not provide granular channel permissions; only a full-access admin key can be used.',
  '凭据已保存': 'Credential saved',
  '保存凭据失败': 'Failed to save credential',
  '凭据已删除': 'Credential deleted',
  '删除凭据失败': 'Failed to delete credential',
  '自营站点已创建': 'Own site created',
  '更新凭据': 'Update credential',
  '配置凭据': 'Configure credential',
  '删除凭据': 'Delete credential',
  '新建自营站点': 'New own site',
  '管理本站保存的自营站点渠道快照与上游管理凭据。': 'Manage channel snapshots saved for own sites and their upstream admin credentials.',
  '加载中…': 'Loading…',
  '点击右上角「新建自营站点」添加站点，再配置管理凭据。': 'Click "New own site" in the top right to add a site, then configure its admin credential.',
  '平台': 'Platform',
  '凭据': 'Credential',
  '渠道数': 'Channels',
  '已关联': 'Linked',
  '待确认': 'Pending',
  '最近同步': 'Last synced',
  'URL': 'URL',
  '删除后该站点将无法同步渠道，直到重新配置凭据；已保存的渠道快照会保留。': 'After deletion, this site cannot sync channels until a credential is configured again; saved channel snapshots are kept.',
  '已启用关联': 'Link enabled',
  '已撤销关联': 'Link revoked',
  '更新关联失败': 'Failed to update link',
  '请输入有效的上游分组 ID': 'Enter a valid upstream group ID',
  '已创建手工关联': 'Manual link created',
  '创建关联失败': 'Failed to create link',
  '已重算自动关联': 'Auto links recalculated',
  '重算自动关联失败': 'Failed to recalculate auto links',
  '渠道详情': 'Channel details',
  '重算中…': 'Recalculating…',
  '重算自动关联': 'Recalculate auto links',
  '外部 ID': 'External ID',
  'Missing 轮次': 'Missing rounds',
  '密钥': 'Key',
  '计费模式': 'Billing mode',
  '最近出现': 'Last seen',
  '上游已删除：该渠道连续缺失': 'Upstream deleted: this channel has been missing for',
  '轮同步，仅保留本地快照。': 'sync rounds; only the local snapshot is kept.',
  '暂无关联': 'No links yet',
  '恢复': 'Restore',
  '撤销': 'Revoke',
  '采纳': 'Accept',
  '上游分组 ID': 'Upstream group ID',
  '备注': 'Note',
  '关联中…': 'Linking…',
  '手工关联': 'Manual link',
  '分组列表接口尚未提供可选项，手工关联请直接填写上游 tokenGroupId；等分组选择接口补齐后替换为下拉。': 'The group list API does not expose options yet. For manual links, enter the upstream tokenGroupId directly; this will become a dropdown once the group picker API is ready.',
  'pricing': 'Pricing',
  '原始 JSON': 'Raw JSON',
  '加载详情…': 'Loading details…',
  '配置管理凭据': 'Configure admin credential',
  '保存中…': 'Saving…',
  '保存凭据': 'Save credential',
  '凭据类型': 'Credential type',
  '上游未提供细粒度渠道权限，只能用 full-access admin key。该 key 可读写整个 sub2api 实例，请妥善保管。': 'The upstream does not provide granular channel permissions; only a full-access admin key can be used. This key can read and write the entire sub2api instance, so keep it secure.',
  '当前 ': 'Current ',
  '粘贴 PAT 或 admin key': 'Paste a PAT or admin key',
  '密钥只保存在本地数据库，保存后立即验证并只在页面上展示脱敏值。': 'The key is stored only in the local database. It is verified right after saving, and only a masked value is shown on the page.',
  '最近一次验证失败：': 'Last verification failed: ',
  '创建中…': 'Creating…',
  '创建站点': 'Create site',
  '例如 自营站 A': 'e.g. Own Site A',
  '站点地址': 'Site URL',
  '自营站点只保存渠道快照，不参与上游代理、签到与巡检。': 'Own sites only store channel snapshots and do not participate in upstream proxy, check-in, or inspection.',
  '渠道': 'Channel',
  '账号类型': 'Account type',
  '自动禁用': 'Auto-disabled',
  '手工': 'Manual',
  '已撤销': 'Revoked',
  '已生效': 'Active',
  '连接管理': 'Connections',
  '连接': 'Connections',
  '分组查询': 'Groups',
  '分组值': 'Group value',
  '分组名称': 'Group name',
  '分组描述': 'Description',
  '倍率': 'Multiplier',
  '分组': 'Groups',
  '模型数': 'Models',
  '刷新上游分组': 'Refresh groups',
  '服务端定时刷新': 'Scheduled refresh',
  '等待首次刷新': 'Awaiting first refresh',
  '待查询': 'Pending',
  '未查询': 'Pending',
  '站点分析': 'Site analysis',
  '分页': 'Pagination',
  '全部站点': 'All sites',
  '搜索账号 / 站点 / 分组': 'Search accounts, sites or groups',
  '搜索模型名称': 'Search models',
  '账号令牌管理': 'Account tokens',
  '{days}天': '{days} days',
  '设置已保存，部分运行应用失败；请重试应用或重启服务': 'Settings were saved, but some changes are pending. Retry applying them or restart the service.',
  '配置已导入，部分运行设置待生效；请重试应用或重启服务': 'Configuration was imported, but some settings are pending. Retry applying them or restart the service.',
  '通知测试：成功': 'Notification test: delivered',
  "状态暂时无法确认": "Status is temporarily unavailable",
  "读取仪表盘失败，请刷新后查看最新统计。": "Could not read the dashboard. Refresh to see the latest statistics.",
  "尚无统计快照": "No statistics snapshot yet",
  "正在等待仪表盘数据。": "Waiting for dashboard data.",
  "统计快照已过期": "Statistics snapshot has expired",
  "最近一分钟没有获得新快照，请刷新后查看。": "No fresh snapshot in the last minute. Refresh to see current statistics.",
  "尚无调用记录": "No request records yet",
  "过去 24 小时没有可用于判断的调用记录。": "No request records are available for the past 24 hours.",
  "近期有失败记录": "Recent failures recorded",
  "过去 24 小时出现过失败请求，可在使用日志中查看原因。": "Some requests failed in the past 24 hours. See usage logs for details.",
  "统计已更新": "Statistics updated",
  "过去 24 小时的调用记录未出现失败。": "No failures were recorded in the past 24 hours.",
  "更新状态未知": "Update status unknown",
  "暂时无法读取更新状态，请重新检查。": "Update status could not be read. Check again.",
  "正在读取更新状态": "Reading update status",
  "等待本地运行时返回状态。": "Waiting for the local runtime status.",
  "更新任务失败": "Update task failed",
  "请查看下方任务日志，确认失败原因。": "See the task logs below for the failure reason.",
  "已回滚版本": "Version rolled back",
  "请核对当前版本，并查看下方任务日志。": "Check the current version and task logs below.",
  "正在等待重启": "Waiting for restart",
  "更新中心正在等待运行时确认。": "The update center is waiting for runtime confirmation.",
  "正在检查更新": "Checking for updates",
  "正在读取可用版本信息。": "Reading available release information.",
  "正在下载更新": "Downloading update",
  "正在准备新版本": "Preparing new version",
  "正在切换版本": "Switching versions",
  "正在执行更新任务": "Running update task",
  "进度与具体步骤见下方任务日志。": "See the task logs below for progress and details.",
  "使用外部更新方式": "Use an external update method",
  "当前运行方式不支持应用内升级。": "This runtime does not support in-app updates.",
  "更新中心待命": "Update center ready",
  "当前没有执行中的更新任务。": "No update task is currently running.",
  "等待请求": "Ready for a request",
  "准备好，等你的下一次请求。": "Ready for your next request.",
  "正在处理请求": "Processing request",
  "当前请求仍在执行，请稍候。": "The current request is still running.",
  "本次请求已完成": "Request completed",
  "已收到本次请求的完成结果。": "The completion result for this request was received.",
  "已停止": "Stopped",
  "你已停止本次生成，可以修改内容后再试。": "You stopped this generation. Edit your input and try again.",
  "回复已结束，需留意": "Response ended without confirmation",
  "已收到内容，但未收到上游的完成信号。": "Content was received, but the upstream did not confirm completion.",
  "请求失败": "Request failed",
  "任务状态暂时未知": "Task status temporarily unknown",
  "暂时无法读取任务进度，正在重新连接。": "Task progress is unavailable. Reconnecting.",
  "快照时间": "Snapshot time",
  '管理员': 'Admin',
  '登录令牌无效': 'Invalid admin token',
  '当前 IP 不在管理白名单中': 'Current IP is not in admin allowlist',
  '当前识别到的管理端 IP（由服务端判定）：': 'Current recognized admin IP (server-side detected):',
  '无法连接到服务器': 'Unable to connect to server',
  '请输入管理员令牌后继续。': 'Enter admin token to continue.',
  '管理员令牌': 'Admin Token',
  '管理员入口': 'Admin Access',
  '部署文档': 'Deployment Docs',
  '管理员登录后继续。': 'Continue with admin sign-in.',
  '仅校验本地服务访问权限，不会把令牌发送到第三方。': 'Only checks local service access and never sends the token to a third party.',
  '验证中...': 'Verifying...',
  '登录': 'Sign In',
  '中转站的中转站': 'The Hub of Hubs',
  '把分散的 New API / One API / OneHub 等站点聚合成统一网关，自动发现模型、智能路由、成本更优。': 'Turn fragmented New API / One API / OneHub sites into one unified gateway with auto model discovery, smart routing, and better cost control.',
  '兼容 New API / One API / OneHub / DoneHub / Veloera / AnyRouter / Sub2API': 'Compatible with New API / One API / OneHub / DoneHub / Veloera / AnyRouter / Sub2API',
  '用户名不能为空': 'Username cannot be empty',
  '用户名最多 24 个字符': 'Username can be at most 24 characters',
  '个人信息': 'Profile',
  '右上角头像实时预览': 'Top-right avatar live preview',
  '用户名': 'Username',
  '例如：小王': 'e.g. Alex',
  '头像（Dicebear 随机） · 风格：': 'Avatar (Dicebear Random) · Style:',
  '换一个随机头像': 'Randomize Avatar',
  '取消': 'Cancel',
  '保存': 'Save',
  '关闭': 'Close',
  '打开': 'Open',
  '导航': 'Navigate',
  '重置': 'Reset',
  '全部': 'All',
  '清空': 'Clear',
  '全部已读': 'Mark All Read',
  '控制台': 'Console',
  '功能': 'Tools',
  '卡密转 sub2api': 'Card Key to sub2api',
  '本地数据处理工具': 'Local data utilities',
  '将卡密批量导出文本转换为 sub2api 可导入的 JSON 文件': 'Convert card-key exports into sub2api-compatible JSON files',
  '选择卡密导出文件': 'Choose a card-key export',
  '支持 UTF-8 / UTF-8 BOM 的 .txt 文件': 'Supports UTF-8 and UTF-8 BOM .txt files',
  '严格模式': 'Strict mode',
  '遇到无效行时立即停止': 'Stop immediately on an invalid line',
  '未找到可转换的账号': 'No convertible accounts found',
  '文件转换失败': 'File conversion failed',
  ' 个输入账号': ' input accounts',
  ' 个输出账号': ' output accounts',
  ' 条提示': ' notices',
  '下载 sub2api JSON': 'Download sub2api JSON',
  'Session 转换器': 'Session Converter',
  '浏览器本地解析，不上传 Token，不写入存储': 'Processed locally in your browser. Tokens are not uploaded or stored.',
  '浏览器本地解析，Token 不上传、不写入存储；仅保存导入分组设置': 'Processed locally in your browser. Tokens are not uploaded or stored; only the import group setting is saved.',
  'ChatGPT Session 格式转换': 'ChatGPT Session Format Converter',
  '支持嵌套 JSON、逐行 JSON、卡密导出文本及多文件': 'Supports nested JSON, JSON Lines, card-key exports, and multiple files',
  'Sub2API 输出账号设置': 'Sub2API account output settings',
  '导入分组': 'Import group',
  '输入分组配置': 'Enter group configuration',
  '并发': 'Concurrency',
  '账号倍率': 'Account rate',
  '模型': 'Models',
  '已选模型': 'Selected models',
  '选择模型': 'Select model',
  '搜索模型': 'Search models',
  '搜索模型...': 'Search models...',
  '可选模型': 'Available models',
  '没有匹配的模型': 'No matching models',
  '复制模型': 'Copy model',
  '移除模型': 'Remove model',
  '添加模型': 'Add model',
  '输入模型后按回车': 'Enter a model and press Enter',
  'Codex 指纹收敛': 'Codex fingerprint convergence',
  '关闭（透传，默认）': 'Off (passthrough, default)',
  '仅设备': 'Device only',
  '设备+会话': 'Device + Session',
  '完全收敛': 'Full convergence',
  '多人共享同一 OAuth 账号时，收敛设备和会话标识；部分账号开启后可能出现额度缩水。': 'When an OAuth account is shared, converge device and session identifiers. Some accounts may see reduced quota after enabling convergence.',
  '部分账号开启收敛后可能出现额度缩水': 'Some accounts may see reduced quota after enabling convergence',
  '输出格式': 'Output format',
  '导入后立即触发刷新 Token': 'Refresh token immediately after import',
  '输入数据': 'Input data',
  '个文件': 'files',
  '选择文件': 'Choose files',
  '填入示例': 'Load example',
  'Session JSON 输入': 'Session JSON input',
  '释放以读取文件': 'Drop files to read',
  '请选择 JSON 或 TXT 文件': 'Choose JSON or TXT files',
  '已忽略非 JSON/TXT 文件': 'Non-JSON/TXT files were ignored',
  '文件读取失败': 'Could not read the selected files',
  '识别': 'Detected',
  '转换': 'Converted',
  '等待输入': 'Waiting for input',
  '转换结果': 'Conversion result',
  '已复制': 'Copied',
  '下载 ZIP': 'Download ZIP',
  '下载 JSON': 'Download JSON',
  '转换输出': 'Converted output',
  '转换后将在此显示 JSON': 'Converted JSON will appear here',
  '输出已就绪': 'Output ready',
  '暂无输出': 'No output',
  '转换统计': 'Conversion summary',
  ' 个账号': ' accounts',
  ' 输出格式': ' output format',
  ' 个跳过项': ' skipped',
  '邮箱': 'Email',
  '过期时间': 'Expires',
  '优先级': 'Priority',
  '来源': 'Source',
  '条': 'more',
  '未找到包含 accessToken 和账号标识的 Session 对象': 'No Session object containing an accessToken and account identity was found',
  '缺少 accessToken': 'Missing accessToken',
  '仪表盘': 'Dashboard',
  '站点': 'Sites',
  '未关联站点': 'Unlinked Site',
  '余额': 'Balance',
  '令牌管理': 'Account Tokens',
  '站点公告': 'Site Announcements',
  '客户余额': 'Customer Balances',
  'OAuth 管理': 'OAuth',
  '下游密钥': 'Downstream Keys',
  '更多': 'More',
  '签到记录': 'Check-in Logs',
  '全部签到': 'Check In All',
  '签到中...': 'Checking In...',
  '刷新状态中...': 'Refreshing...',
  '刷新账户状态': 'Refresh Account Status',
  '+ 添加账号': '+ Add Account',
  '路由': 'Routes',
  '模型路由': 'Model Routes',
  '使用日志': 'Usage Logs',
  '暂无使用日志': 'No Usage Logs',
  '可用性监控': 'Availability Monitor',
  '系统': 'System',
  '设置': 'Settings',
  '程序日志': 'System Logs',
  '导入/导出': 'Import/Export',
  '通知设置': 'Notification Settings',
  '暂无通知': 'No Notifications',
  '模型广场': 'Model Marketplace',
  '模型广场刷新进行中': 'Marketplace refresh in progress',
  '已开始刷新模型广场': 'Started refreshing marketplace',
  '没有找到匹配结果': 'No matching results',
  '搜索站点、账号、模型、日志...': 'Search sites, accounts, models, logs...',
  '模型操练场': 'Model Playground',
  '模型测试': 'Model Testing',
  '关于': 'About',
  '关于 Metapi': 'About Metapi',
  '站点文档': 'Site Docs',
  '任务状态已更新': 'Task status updated',
  '会话已过期，请重新登录': 'Session expired, please sign in again',
  '首次使用建议先阅读站点文档：': 'For first-time setup, read site docs: ',
  '首次使用建议先阅读快速上手：': 'For first-time setup, start with Quick Start: ',
  '首次使用建议先阅读快速开始：': 'For first-time setup, start with Quick Start: ',
  '个人信息已保存': 'Profile saved',
  '搜索': 'Search',
  '搜索 (Ctrl+K)': 'Search (Ctrl+K)',
  '通知': 'Notifications',
  '浅色': 'Light',
  '深色': 'Dark',
  '跟随系统': 'Follow System',
  '浅色模式': 'Light Mode',
  '深色模式': 'Dark Mode',
  '退出登录': 'Sign Out',
  '收起侧边栏': 'Collapse Sidebar',
  '系统设置': 'System Settings',
  '站点管理': 'Site Management',
  '账号管理': 'Connection Management',
  '导入 / 导出': 'Import / Export',
  '监控内嵌': 'Embedded Monitor',
  '品牌': 'Brands',
  '全部品牌': 'All Brands',
  '其他': 'Other',
  '供应商': 'Providers',
  '排序方式': 'Sort By',
  '使用次数': 'Request Count',
  '隐藏已禁用': 'Hide Disabled',
  '暂无启用的站点': 'No Enabled Sites',
  '暂无启用的连接': 'No Enabled Connections',
  '关闭“隐藏已禁用”可查看已禁用项。': 'Turn off "Hide Disabled" to view disabled items.',
  '连接代理（可选）': 'Connection Proxy (Optional)',
  '留空时使用站点或系统代理；填写后用于此连接的验证和后续请求。': 'Leave blank to use the site or system proxy. A custom proxy applies to verification and subsequent requests for this connection.',
  '统计范围': 'Reporting Period',
  '全部模型按调用次数排序，每页 10 项': 'All Models by Request Count, 10 per Page',
  '模型用量分页': 'Model Usage Pagination',
  '上一页': 'Previous Page',
  '下一页': 'Next Page',
  '账号数': 'Accounts',
  '令牌数': 'Tokens',
  '延迟': 'Latency',
  '成功率': 'Success Rate',
  '名称': 'Name',
  '收起': 'Collapse',
  '筛选': 'Filter',
  '加载元数据中...': 'Loading metadata...',
  '卡片视图': 'Card View',
  '表格视图': 'Table View',
  '模糊搜索模型名称': 'Fuzzy Search Model Name',
  '覆盖槽位': 'Coverage Slots',
  '去重账号': 'Unique Accounts',
  '平均延迟': 'Avg Latency',
  '共': 'Total',
  '个模型': 'models',
  '个账号': 'accounts',
  '个令牌': 'tokens',
  '个站点': 'sites',
  '令牌': 'Token',
  '复制': 'Copy',
  '复制模型名': 'Copy Model Name',
  '展开': 'Expand',
  '健康': 'Healthy',
  '风险': 'Risk',
  '低延迟': 'Low Latency',
  '基础信息': 'Basic Info',
  '接口能力': 'Endpoint Capabilities',
  '分组计费': 'Group Pricing',
  '暂无标签': 'No Tags',
  '未提供': 'Not Provided',
  '暂无价格元数据': 'No Pricing Metadata',
  '正在加载价格元数据...': 'Loading pricing metadata...',
  '正在加载模型元数据...': 'Loading model metadata...',
  '上游未提供模型说明。': 'Upstream did not provide a model description.',
  '上游未提供文字说明，但已同步标签、能力或价格信息。': 'Upstream did not provide a text description, but tags, capabilities, or pricing data were synchronized.',
  '当前上游仅返回模型 ID，未返回说明字段（常见于很多站点）。': 'The upstream returned only model IDs and no description field (common on many sites).',
  '暂无模型数据': 'No Model Data',
  '请先检查站点与账号状态，然后点击刷新。': 'Check site and account status first, then refresh.',
  '模型名称': 'Model Name',
  '操作': 'Actions',
  '每页条数': 'Rows Per Page',
  '查看': 'Viewing',
  '来自供应商': 'From Provider',
  '品牌的所有模型': 'Brand Models',
  '的模型': 'models',
  '其他未归类的模型': 'Other uncategorized models',
  '所有模型 accountCount 累计值，同一账号在多个模型中会重复计数': 'Cumulative accountCount across all models; same account may be counted repeatedly.',
  '当前筛选范围内去重后的唯一账号数': 'Unique deduplicated accounts in current filters.',
  '刷新选中概率': 'Refresh Selection Probability',
  '自动重建': 'Auto Rebuild',
  '手动增改路由': 'Manual Route Edit',
  '隐藏手动模式': 'Hide Manual Mode',
  '新建群组': 'Create Group',
  '收起群组创建': 'Hide Group Creator',
  '用于创建群组路由（聚合多个上游模型为一个下游模型名，即模型重定向）；自动路由仍会保持开启。': 'Use this to create a group route (aggregate multiple upstream models as one downstream model name); auto-routing remains enabled.',
  '群组显示名（可选，例如 claude-opus-4-6）': 'Group display name (optional, e.g. claude-opus-4-6)',
  '创建群组': 'Create Group',
  '群组已创建': 'Group created',
  '创建群组失败': 'Failed to create group',
  '搜索模型路由...': 'Search model routes...',
  '通道数量': 'Channel Count',
  '排序字段': 'Sort Field',
  '切换排序方向': 'Toggle Sort Direction',
  '升序 ↑': 'Ascending ↑',
  '降序 ↓': 'Descending ↓',
  '手动模式适合高级场景；自动路由仍会保持开启。': 'Manual mode fits advanced scenarios; auto-routing stays enabled.',
  '路由名称（可选，例如 claude 系列）': 'Route name (optional, e.g. Claude Series)',
  '图标（可选，支持 emoji）': 'Icon (optional, supports emoji)',
  '模型匹配（如 gpt-4o、claude-*、re:^claude-.*$）': 'Model pattern (e.g. gpt-4o, claude-*, re:^claude-.*$)',
  '正则请使用 re: 前缀；例如 re:^claude-(opus|sonnet)-4-6$': 'Use re: prefix for regex, e.g. re:^claude-(opus|sonnet)-4-6$',
  '模型映射 key 支持精确匹配、通配符和 re: 正则；按顺序匹配，精确优先。': 'Model mapping keys support exact, glob and re: regex; evaluated in order with exact priority.',
  '规则预览：命中样本': 'Rule preview: matched samples',
  '当前暂无可预览模型，请先同步模型。': 'No preview models yet. Sync models first.',
  '当前规则未命中任何样本模型。': 'Current rule does not match any sample models.',
  '仅展示前 12 个命中样本。': 'Showing only the first 12 matched samples.',
  '映射预览': 'Mapping preview',
  '启用': 'Enabled',
  '禁用': 'Disabled',
  '通道': 'channels',
  '按模型过滤': 'Filter by model',
  '排序保存中': 'Saving order',
  '删除路由': 'Delete Route',
  '选择账号': 'Select Account',
  '条路由': 'routes',
  '品牌路由': 'Brand Routes',
  '群组': 'Groups',
  '全部群组': 'All Groups',
  '群组路由': 'Group Routes',
  '查看群组路由': 'Viewing group routes',
  '查看未归类品牌路由': 'Viewing uncategorized brand routes',
  '当前精确路由': 'Current exact routes',
  '条，为避免首屏卡顿，默认不自动计算概率，点击“加载选择解释”后按需获取。': 'routes. To avoid first-screen lag, probabilities are not auto-calculated by default. Click "Load Selection Explanation" to fetch when needed.',
  '通配符路由按请求实时决策；概率解释仅在精确模型路由中展示。': 'Wildcard routes are decided in real time; probability explanation is shown only for exact model routes.',
  '通配符路由按请求实时决策；概率解释在当前路由内统一估算。': 'Wildcard routes are decided in real time; probability explanation is estimated uniformly within the current route.',
  '系统会根据模型可用性自动生成路由。优先级按 P0/P1 等桶管理，同一桶内可有多个通道；拖动通道或灰色分隔线即可调整。精确模型路由会自动过滤只支持该模型的账号和令牌。群组路由中的优先级调整会直接回写来源通道。选中概率表示请求到达时该通道被选中的概率。成本来源优先级为：实测成本 → 账号配置成本 → 目录参考价 → 默认回退单价。': 'Routes are auto-generated by model availability. Priorities are managed as P0/P1 buckets, and multiple channels can share the same bucket; drag channels or the gray separators to adjust them. Exact model routes auto-filter accounts and tokens that support that model. Priority edits inside group routes write back to the source channels directly. Selection probability is the chance a channel is chosen. Cost priority: measured cost -> account configured cost -> catalog reference price -> default fallback unit price.',
  '该群组会将多个来源模型聚合为一个对外模型名；这里调整优先级桶时会直接回写来源通道。若某个来源模型被其他群组复用，保存前会提示影响范围。': 'This group aggregates multiple source models into one public model name. Priority bucket edits here write back to the source channels directly. If a source model is reused by other groups, you will be warned about the impact before saving.',
  '通配符路由按请求实时决策；下方优先级桶在整条路由内全局生效，来源模型只作为通道标签展示。': 'Wildcard routes decide per request. The priority buckets below apply globally across the whole route, while source models are shown only as channel labels.',
  '系统会根据模型可用性自动生成路由；精确模型路由会自动过滤只支持该模型的账号和令牌。': 'Routes are auto-generated by model availability; exact model routes auto-filter accounts and tokens that support that model.',
  'P 值是硬优先级，只会在当前最高可用优先级内结合权重、成本和健康度随机选择': 'P value is a hard priority. Selection stays within the highest available priority tier, then chooses randomly using weight, cost, and health signals.',
  '忽略 P 值，按全局顺序依次调用；连续失败 3 次后进入分级冷却': 'Ignore P value and call in global order; after 3 consecutive failures the channel enters staged cooldown.',
  '先避开最近失败或不健康站点，再在稳定池里按顺序轮询；P 值表示轮询顺位': 'Avoid recently failed or unhealthy sites first, then rotate through the stable pool in order; P value means rotation order.',
  '当前策略不看 P 值；如果之后切回其他策略，拖拽保存的顺序仍会保留。': 'This strategy does not use P value; if you switch back to other strategies later, the saved drag order is still kept.',
  '当前策略下，稳定站点会按 P 顺序轮换；不稳定站点会被自动降权或临时避让。': 'Under this strategy, stable sites rotate by P order; unstable sites are automatically downweighted or temporarily avoided.',
  '只要更高优先级还有可用通道，后面的通道本次就不会参与选择。': 'As long as a higher-priority tier still has available channels, later channels will not participate in this selection.',
  '选中概率用于解释当前策略下这一次请求更可能落到哪里；轮询和稳定优先更适合把它当作顺序参考。': 'Selection probability explains where this request is more likely to land under the current strategy; for round robin and stable first it is better treated as an order hint.',
  '代理端点': 'Proxy Endpoints',
  '路由行为': 'Routing Behavior',
  '指标口径': 'Metric Notes',
  'metapi 将多个上游兼容供应商聚合为统一的 OpenAI / Claude 下游兼容入口。': 'Metapi aggregates multiple upstream compatible providers into a unified OpenAI / Claude compatible downstream endpoint.',
  '核心目标：自动签到、自动模型发现、自动路由重建、统一代理可观测性。': 'Core goals: auto check-in, auto model discovery, auto route rebuild, and unified proxy observability.',
  '1. 路由根据模型可用性自动生成。': '1. Routes are auto-generated based on model availability.',
  '2. 当模型或账号发生变更时，路由通道会自动重建。': '2. Route channels are auto-rebuilt when models or accounts change.',
  '3. 手动覆盖配置为可选项，且会尽可能保留。': '3. Manual overrides are optional and kept whenever possible.',
  '4. 成本来源优先级：实测成本 → 账号配置成本 → 目录参考价 → 默认回退单价。': '4. Cost source priority: measured cost -> account configured cost -> catalog reference price -> default fallback unit price.',
  '5. 同站点多通道会进行概率分摊，避免仅因通道数量导致过度偏置。': '5. Multi-channel routes from the same site share probability to avoid bias from channel count alone.',
  '1. 模型广场价格来自上游目录数据，用于展示参考。': '1. Marketplace prices come from upstream catalog data for reference.',
  '2. 路由实测成本来自代理真实请求统计，两者不是同一数据源。': '2. Route measured cost comes from real proxy requests; it is not the same data source.',
  '3. 覆盖槽位是模型维度累计值；去重账号是唯一账号数。': '3. Coverage slots are model-level cumulative counts; unique accounts are deduplicated account counts.',
  '请求超时（': 'Request timed out (',
  '未知账号': 'Unknown Account',
  '未知站点': 'Unknown Site',
  '未知': 'Unknown',
  '未设置': 'Not Set',
  '成功': 'Success',
  '失败': 'Failed',
  '警告': 'Warning',
  '信息': 'Info',
  '异常': 'Error',
  '加载中...': 'Loading...',
  '刷新': 'Refresh',
  '保存中...': 'Saving...',
  '保存失败': 'Save failed',
  '同步中...': 'Syncing...',
  '同步': 'Sync',
  '添加': 'Add',
  '编辑': 'Edit',
  '删除': 'Delete',
  '选择站点': 'Select Site',
  '选择令牌（可选）': 'Select Token (optional)',
  '选择账号后同步站点令牌': 'Select an account to sync site tokens',
  '站点名称': 'Site Name',
  '站点 URL (例如 https://api.example.com)': 'Site URL (e.g. https://api.example.com)',
  '自动检测': 'Auto Detect',
  '检测中': 'Detecting',
  '保存站点': 'Save Site',
  '保存修改': 'Save Changes',
  '编辑站点': 'Edit Site',
  '添加站点': 'Add Site',
  '暂无站点': 'No Sites',
  '点击“+ 添加站点”开始使用。': 'Click "+ Add Site" to start.',
  '重建中...': 'Rebuilding...',
  '发送中...': 'Sending...',
  '导入中...': 'Importing...',
  '创建中...': 'Creating...',
  '更新中...': 'Updating...',
  '登录并添加...': 'Logging in and adding...',
  '添加中...': 'Adding...',
  '同步站点令牌': 'Sync Site Tokens',
  '同步全部账号': 'Sync All Accounts',
  '+ 新增令牌': '+ New Token',
  '保存通知设置': 'Save Notification Settings',
  '发送测试通知': 'Send Test Notification',
  '通知设置已保存': 'Notification settings saved',
  '测试通知已发送': 'Test notification sent',
  '操作失败': 'Operation failed',
  '操作已中止': 'Operation aborted',
  '清空日志': 'Clear Logs',
  '加载更多': 'Load More',
  '全部类型': 'All Types',
  '仅看未读': 'Unread Only',
  '时间': 'Time',
  '类型': 'Type',
  '级别': 'Level',
  '标题': 'Title',
  '内容': 'Content',
  '状态': 'Status',
  '已读': 'Read',
  '未读': 'Unread',
  '标记已读': 'Mark Read',
  '标记中...': 'Marking...',
  '清空中...': 'Clearing...',

  // About page
  '中转站的中转站 — 将你在各处注册的 New API / One API / OneHub 等 AI 中转站聚合为一个统一网关。一个 API Key、一个入口，自动发现模型、智能路由、成本最优。': 'The hub of hubs — aggregate all your New API / One API / OneHub relay sites into one unified gateway. One API Key, one endpoint, with auto model discovery, smart routing, and cost optimization.',
  '核心特色': 'Key Features',
  '统一代理网关': 'Unified Proxy Gateway',
  '一个 Key、一个入口，兼容 OpenAI / Claude 下游格式': 'One Key, one endpoint, compatible with OpenAI / Claude downstream formats',
  '智能路由引擎': 'Smart Routing Engine',
  '按成本、延迟、成功率自动选择最优通道，故障自动转移': 'Auto-selects the optimal channel by cost, latency, and success rate with automatic failover',
  '多站点聚合': 'Multi-Site Aggregation',
  '集中管理 New API / One API / OneHub / DoneHub / Veloera 等': 'Centrally manage New API / One API / OneHub / DoneHub / Veloera and more',
  '自动模型发现': 'Auto Model Discovery',
  '上游新增模型自动出现在模型列表，零配置路由生成': 'New upstream models appear automatically, with zero-config route generation',
  '跨站模型覆盖、定价对比、延迟与成功率实测数据': 'Cross-site model coverage, pricing comparison, latency and success rate metrics',
  '自动签到': 'Auto Check-in',
  '定时签到 + 余额刷新，不再手动操心': 'Scheduled check-in and balance refresh, never miss one again',
  '多渠道告警': 'Multi-Channel Alerts',
  'Webhook / Bark / Server酱 / 邮件，余额不足及时提醒': 'Webhook / Bark / ServerChan / Email — get notified when balance is low',
  '轻量部署': 'Lightweight Deployment',
  '单 Docker 容器，内置 SQLite，无外部依赖': 'Single Docker container with built-in SQLite, no external dependencies',
  '技术栈': 'Tech Stack',
  '高性能 Node.js 后端框架': 'High-performance Node.js backend framework',
  '用户界面库': 'User interface library',
  '端到端类型安全': 'End-to-end type safety',
  '原子化样式框架': 'Utility-first CSS framework',
  '轻量 TypeScript ORM': 'Lightweight TypeScript ORM',
  '零配置嵌入式数据库': 'Zero-config embedded database',
  '项目链接': 'Project Links',
  '数据与隐私': 'Data & Privacy',
  'Metapi 完全自托管，所有数据（账号、令牌、路由、日志）均存储在本地 SQLite 数据库中，不会向任何第三方发送数据。代理请求仅在你的服务器与上游站点之间直连传输。': 'Metapi is fully self-hosted. All data (accounts, tokens, routes, logs) is stored in a local SQLite database and never sent to any third party. Proxy requests travel directly between your server and upstream sites.',
};

for (const [source, target] of Object.entries(zhToEnSupplemental)) {
  if (!zhToEn[source]) {
    zhToEn[source] = target;
  }
}

const HAS_HAN_RE = /[\u3400-\u9fff]/;
const HAN_BLOCK_RE = /[\u3400-\u9fff]+/g;
const LATIN_OR_DIGIT_RE = /[A-Za-z0-9]/;
const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'] as const;
const SKIP_PARENT_SELECTOR = 'script, style, code, pre, kbd, samp, [translate="no"]';
const textNodeOriginalMap = new WeakMap<Text, string>();
const elementAttrOriginalMap = new WeakMap<Element, Map<string, string>>();

const CJK_PUNCT_TO_ASCII: Record<string, string> = {
  '，': ', ',
  '。': '. ',
  '：': ': ',
  '；': '; ',
  '！': '! ',
  '？': '? ',
  '（': '(',
  '）': ')',
  '【': '[',
  '】': ']',
  '“': '"',
  '”': '"',
  '‘': '\'',
  '’': '\'',
  '、': ', ',
};

const HAS_CJK_PUNCT_RE = /[，。：；！？（）【】“”‘’、]/;
function normalizeEnglishPunctuation(text: string): string {
  return text.replace(/[，。：；！？（）【】“”‘’、]/g, (ch) => CJK_PUNCT_TO_ASCII[ch] ?? ch);
}

function enforceStrictEnglish(text: string): string {
  const normalizedPunctuation = normalizeEnglishPunctuation(text);
  const strippedHan = normalizedPunctuation.replace(HAN_BLOCK_RE, ' ');
  const compacted = strippedHan.replace(/\s+/g, ' ').trim();
  if (!compacted) return 'Untranslated';
  if (!LATIN_OR_DIGIT_RE.test(compacted)) return 'Untranslated';
  return compacted;
}

function resolveStoredLanguage(): Language {
  const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  if (stored === 'zh' || stored === 'en') return stored;
  return 'en';
}

let runtimeLanguage: Language = 'zh';

export function createTranslator(supplemental?: Record<string, string>) {
  const messages = supplemental ? { ...supplemental, ...zhToEn } : zhToEn;
  const phrases = Object.entries(messages).sort((a, b) => b[0].length - a[0].length);

  return (text: string, language: Language = runtimeLanguage, context?: EnumTranslationContext): string => {
    if (language === 'zh') return text;
    if (!text) return text;
    const contextual: Readonly<Record<string, string>> | undefined = context ? enumTranslationContexts[context] : undefined;
    if (contextual && Object.hasOwn(contextual, text)) return contextual[text];
    if (!HAS_HAN_RE.test(text)) return normalizeEnglishPunctuation(messages[text] ?? text);
    const exact = messages[text];
    if (exact) return normalizeEnglishPunctuation(exact);

    let translated = text;
    for (const [source, target] of phrases) {
      if (!source || source === target) continue;
      if (!translated.includes(source)) continue;
      translated = translated.split(source).join(target);
    }
    if (HAS_HAN_RE.test(translated)) return enforceStrictEnglish(translated);
    return normalizeEnglishPunctuation(translated);
  };
}

export const translateText = createTranslator();

export function formatMessage(source: string, values: Record<string, string | number>, translate: (text: string) => string = tr): string {
  return translate(source).replace(/\{(\w+)\}/g, (placeholder, key: string) => String(values[key] ?? placeholder));
}

export function tr(text: string, context?: EnumTranslationContext): string {
  return translateText(text, runtimeLanguage, context);
}

type I18nContextValue = {
  language: Language;
  setLanguage: (next: Language) => void;
  toggleLanguage: () => void;
  t: (text: string, context?: EnumTranslationContext) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  translate = translateText,
}: { children: React.ReactNode; translate?: typeof translateText }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const resolved = resolveStoredLanguage();
    runtimeLanguage = resolved;
    return resolved;
  });

  useEffect(() => {
    runtimeLanguage = language;
    document.documentElement.setAttribute('lang', language === 'zh' ? 'zh-CN' : 'en');
  }, [language]);

  useEffect(() => {
    const root = document.body;
    if (!root) return;

    const shouldTranslateTextNode = (node: Text): boolean => {
      const parent = node.parentElement;
      if (!parent) return false;
      if (parent.closest(SKIP_PARENT_SELECTOR)) return false;
      if (parent.isContentEditable) return false;
      const value = node.nodeValue || '';
      if (!value.trim()) return false;
      if (!HAS_HAN_RE.test(value) && !HAS_CJK_PUNCT_RE.test(value) && language !== 'zh') return false;
      return true;
    };

    const processTextNode = (node: Text) => {
      if (!shouldTranslateTextNode(node)) return;
      const current = node.nodeValue || '';
      const stored = textNodeOriginalMap.get(node);
      if (!stored) {
        textNodeOriginalMap.set(node, current);
      } else {
        // 已翻译的 DOM 仍属于原中文源文案，语言切换不能把译文记成新源。
        const expected = translate(stored, 'en');
        if (current !== expected && current !== stored) {
          textNodeOriginalMap.set(node, current);
        }
      }
      const source = textNodeOriginalMap.get(node) || current;
      const next = translate(source, language);
      if (next !== current) {
        node.nodeValue = next;
      }
    };

    const processElementAttrs = (el: Element) => {
      if (el.closest(SKIP_PARENT_SELECTOR)) return;
      let attrMap = elementAttrOriginalMap.get(el);
      if (!attrMap) {
        attrMap = new Map<string, string>();
        elementAttrOriginalMap.set(el, attrMap);
      }

      for (const attr of TRANSLATABLE_ATTRS) {
        const current = el.getAttribute(attr);
        if (!current || !current.trim()) continue;
        const stored = attrMap.get(attr);
        if (!stored) {
          attrMap.set(attr, current);
        } else {
          const expected = translate(stored, 'en');
          if (current !== expected && current !== stored) {
            attrMap.set(attr, current);
          }
        }

        const source = attrMap.get(attr) || current;
        const next = translate(source, language);
        if (next !== current) {
          el.setAttribute(attr, next);
        }
      }
    };

    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        processTextNode(node as Text);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const el = node as Element;
      processElementAttrs(el);
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
    };

    walk(root);
    if (language !== 'en') {
      return;
    }

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') {
          processTextNode(record.target as Text);
          continue;
        }

        if (record.type === 'attributes') {
          processElementAttrs(record.target as Element);
          continue;
        }

        if (record.type === 'childList') {
          for (const node of Array.from(record.addedNodes)) {
            walk(node);
          }
        }
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRS],
    });

    return () => {
      observer.disconnect();
    };
  }, [language, translate]);

  const setLanguage = useCallback((next: Language) => {
    runtimeLanguage = next;
    setLanguageState(next);
    localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    document.documentElement.setAttribute('lang', next === 'zh' ? 'zh-CN' : 'en');
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguage(language === 'zh' ? 'en' : 'zh');
  }, [language, setLanguage]);

  const t = useCallback((text: string, context?: EnumTranslationContext) => translate(text, language, context), [language, translate]);

  const value = useMemo<I18nContextValue>(() => ({
    language,
    setLanguage,
    toggleLanguage,
    t,
  }), [language, setLanguage, toggleLanguage, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (!value) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return value;
}
