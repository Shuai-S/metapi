import { useEffect, useMemo, useRef, useState } from "react";
import { api, type AccountLookupMatch } from "../../api.js";
import CenteredModal from "../../components/CenteredModal.js";
import ModernSelect from "../../components/ModernSelect.js";
import ResponsiveFormGrid from "../../components/ResponsiveFormGrid.js";
import { useToast } from "../../components/Toast.js";
import { formInputStyle } from "../../components/formStyles.js";
import { getSiteInitializationPreset } from "../../../shared/siteInitializationPresets.js";
import { parseBatchApiKeys } from "../../../shared/apiKeyBatch.js";
import { SITE_DOCS_URL } from "../../docsLink.js";
import AccountProxyField from "./AccountProxyField.js";
import {
  ADD_PANEL_TITLE,
  CONNECTION_KIND_CARDS,
  type ConnectionKind,
} from "./connectionVocabulary.js";
import {
  buildAddAccountPrereqHint,
  buildVerifyFailureHint,
  normalizeVerifyFailureMessage,
} from "../helpers/accountVerifyFeedback.js";
import {
  type AccountConnectionDisplayType,
  extractPlatformUserId,
  parseAccountExtraConfig,
  resolveAccountConnectionDisplay,
} from "../helpers/accountConnection.js";

const SITE_SELECT_SEARCH_PLACEHOLDER = "筛选站点（名称 / 平台 / URL）";

type EditableConnectionType = "session" | "apikey" | "password";

function createLoginForm() {
  return { siteId: 0, username: "", password: "", remark: "", proxyUrl: "" };
}

function createTokenForm(credentialMode: "session" | "apikey" = "session") {
  return {
    siteId: 0,
    username: "",
    remark: "",
    accessToken: "",
    platformUserId: "",
    refreshToken: "",
    tokenExpiresAt: "",
    proxyUrl: "",
    credentialMode,
    skipModelFetch: false,
  };
}

function createEditForm(account: any) {
  const connectionDisplay = resolveAccountConnectionDisplay(account);
  const parsed = parseAccountExtraConfig(account);
  const managedAuth = parsed.sub2apiAuth || {};
  return {
    connectionType: connectionDisplay.type as AccountConnectionDisplayType,
    username: account?.username || "",
    password: "",
    // 过期是服务端算出来的派生状态，不能手工写回；编辑态统一落成 active/disabled。
    status: account?.status === "disabled" ? "disabled" : "active",
    checkinEnabled: account?.checkinEnabled !== false,
    unitCost:
      account?.unitCost === null || account?.unitCost === undefined
        ? ""
        : String(account.unitCost),
    remark: account?.remark || "",
    accessToken:
      connectionDisplay.type === "apikey"
        ? account?.apiToken || account?.accessToken || ""
        : account?.accessToken || "",
    apiToken: account?.apiToken || "",
    isPinned: !!account?.isPinned,
    platformUserId: extractPlatformUserId(account),
    refreshToken:
      typeof managedAuth.refreshToken === "string" ? managedAuth.refreshToken : "",
    tokenExpiresAt: managedAuth.tokenExpiresAt ? String(managedAuth.tokenExpiresAt) : "",
    proxyUrl: parsed?.proxyUrl || "",
  };
}

export type ConnectionEditorIntent = {
  requestId: number;
  siteId: number;
  credentialMode: "session" | "apikey";
  presetId: string | null;
  applyPresetModels: boolean;
  skipModelFetch: boolean;
};

type ConnectionEditorPanelProps = {
  mode: "create" | "edit";
  open: boolean;
  account?: any;
  initialIntent?: ConnectionEditorIntent | null;
  sites: any[];
  onClose: () => void;
  /** 创建成功后回传新连接 id，供列表定位；编辑态 id 恒为该连接。 */
  onSaved: (createdAccountId?: number) => void;
  /** 编辑遇到 409 时只刷新数据，不关闭面板。 */
  onConflictRefresh?: () => void;
  /** 查重命中后跳到已有连接的编辑器。 */
  onOpenAccount?: (accountId: number) => void;
  onRequestCredentialReplace?: (account: any) => void;
};

export default function ConnectionEditorPanel({
  mode,
  open,
  account,
  initialIntent,
  sites,
  onClose,
  onSaved,
  onConflictRefresh,
  onOpenAccount,
  onRequestCredentialReplace,
}: ConnectionEditorPanelProps) {
  const toast = useToast();
  const inputStyle = formInputStyle;
  const accountId = Number(account?.id) || 0;
  const showAdd = mode === "create" && open;
  const editingAccount = mode === "edit" && open ? account : null;
  const closeAddPanel = onClose;
  const closeEditPanel = onClose;

  const [addMode, setAddMode] = useState<"token" | "login">("token");
  const [loginForm, setLoginForm] = useState(createLoginForm);
  const [tokenForm, setTokenForm] = useState(() => createTokenForm());
  const [createIntentPresetId, setCreateIntentPresetId] = useState<string | null>(null);
  const [applyCreatePresetModels, setApplyCreatePresetModels] = useState(false);
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editForm, setEditForm] = useState(() => createEditForm(null));
  const [savingEdit, setSavingEdit] = useState(false);
  const [editConflict, setEditConflict] = useState<string | null>(null);
  /** 换连接方式会改写身份/凭证语义，必须显式确认后才允许保存。 */
  const [kindSwitchConfirmed, setKindSwitchConfirmed] = useState(false);
  /** 创建前查重命中的已有连接；非空时阻塞创建并让用户选择。 */
  const [duplicateMatches, setDuplicateMatches] = useState<AccountLookupMatch[] | null>(null);
  const tokenVerificationRequestRef = useRef(0);
  const lastIntentRef = useRef<number | null>(null);
  const openedOnceRef = useRef(false);

  const selectedTokenSite = useMemo(
    () => sites.find((item) => item.id === tokenForm.siteId) || null,
    [sites, tokenForm.siteId],
  );
  const parsedApiKeys = useMemo(
    () =>
      tokenForm.credentialMode === "apikey"
        ? parseBatchApiKeys(tokenForm.accessToken)
        : [],
    [tokenForm.credentialMode, tokenForm.accessToken],
  );
  const isTokenBatchMode =
    tokenForm.credentialMode === "apikey" && parsedApiKeys.length > 1;
  const siteSelectOptions = useMemo(
    () => [
      { value: "0", label: "选择站点" },
      ...sites.map((site: any) => ({
        value: String(site.id),
        label: `${site.name} (${site.platform})`,
        description: site.url || undefined,
      })),
    ],
    [sites],
  );
  const isSub2ApiLoginSelected =
    sites.find((site: any) => site.id === loginForm.siteId)?.platform?.toLowerCase() ===
    "sub2api";
  const isSub2ApiSelected =
    (selectedTokenSite?.platform || "").toLowerCase() === "sub2api";
  const createIntentPreset = useMemo(
    () => getSiteInitializationPreset(createIntentPresetId),
    [createIntentPresetId],
  );
  const verifyFailureHint = buildVerifyFailureHint(verifyResult);
  const addAccountPrereqHint = buildAddAccountPrereqHint(verifyResult);
  const editingOriginalConnectionType = editingAccount
    ? resolveAccountConnectionDisplay(editingAccount).type
    : "session";
  const editPasswordPlaceholder =
    editingOriginalConnectionType === "password"
      ? "账号密码（留空则保留已保存密码）"
      : "账号密码（转换为 Password 必填）";
  const canAddVerifiedConnection = Boolean(
    verifyResult?.success &&
    ((tokenForm.credentialMode === "apikey" &&
      verifyResult.tokenType === "apikey") ||
      (tokenForm.credentialMode !== "apikey" &&
        verifyResult.tokenType === "session")),
  );
  const canSubmitApiKeyConnection =
    tokenForm.credentialMode === "apikey"
      ? isTokenBatchMode || canAddVerifiedConnection || !!tokenForm.skipModelFetch
      : canAddVerifiedConnection;
  const addKind: ConnectionKind =
    tokenForm.credentialMode === "apikey"
      ? "apikey"
      : addMode === "login"
        ? "login"
        : "token";

  const resetAddForms = (credentialMode: "session" | "apikey" = "session") => {
    setAddMode("token");
    setLoginForm(createLoginForm());
    setTokenForm(createTokenForm(credentialMode));
    setCreateIntentPresetId(null);
    setApplyCreatePresetModels(false);
    setVerifyResult(null);
  };

  const selectAddKind = (kind: ConnectionKind) => {
    setVerifyResult(null);
    setTokenForm((current) => ({
      ...current,
      credentialMode: kind === "apikey" ? "apikey" : "session",
    }));
    setAddMode(kind === "login" ? "login" : "token");
  };

  // 打开时重置：create 每次从干净表单开始，edit 从当前连接快照回填。
  useEffect(() => {
    if (!open) {
      openedOnceRef.current = false;
      setVerifying(false);
      setSaving(false);
      setSavingEdit(false);
      return;
    }
    if (openedOnceRef.current) return;
    openedOnceRef.current = true;
    if (mode === "create") {
      resetAddForms();
    }
  }, [open, mode]);

  useEffect(() => {
    if (mode !== "edit" || !open || !accountId) return;
    setEditForm(createEditForm(account));
    setKindSwitchConfirmed(false);
  }, [mode, open, accountId, account?.identityRevision]);

  const originalConnectionType = useMemo<EditableConnectionType | null>(
    () =>
      editingAccount
        ? (resolveAccountConnectionDisplay(editingAccount).type as EditableConnectionType)
        : null,
    [editingAccount],
  );
  const connectionKindChanged = Boolean(
    editingAccount &&
      originalConnectionType &&
      originalConnectionType !== editForm.connectionType,
  );

  useEffect(() => {
    if (!showAdd || !initialIntent) return;
    if (lastIntentRef.current === initialIntent.requestId) return;
    lastIntentRef.current = initialIntent.requestId;
    setAddMode("token");
    setVerifyResult(null);
    setCreateIntentPresetId(initialIntent.presetId);
    setApplyCreatePresetModels(initialIntent.applyPresetModels);
    setLoginForm(createLoginForm());
    setTokenForm({
      ...createTokenForm(initialIntent.credentialMode),
      siteId: initialIntent.siteId,
      skipModelFetch: initialIntent.skipModelFetch,
    });
  }, [showAdd, initialIntent]);

  // 凭证或代理变化后旧验证结论立即作废。
  useEffect(() => {
    tokenVerificationRequestRef.current += 1;
    setVerifyResult(null);
    setVerifying(false);
    return () => {
      tokenVerificationRequestRef.current += 1;
    };
  }, [
    tokenForm.siteId,
    tokenForm.accessToken,
    tokenForm.platformUserId,
    tokenForm.proxyUrl,
    addMode,
    showAdd,
  ]);

  const handleLoginAdd = async () => {
    if (!loginForm.siteId || !loginForm.username || !loginForm.password) return;
    setSaving(true);
    try {
      const result = await api.loginAccount({ ...loginForm, proxyUrl: loginForm.proxyUrl.trim() || undefined });
      if (result.success) {
        onClose();
        const msg = result.apiTokenFound
          ? `账号 "${loginForm.username}" 已添加，API Token 已自动获取`
          : `账号 "${loginForm.username}" 已添加（未找到 API Token，请手动设置）`;
        toast.success(msg);
        const createdAccountId = Number(result?.id) || 0;
        onSaved(createdAccountId > 0 ? createdAccountId : undefined);
      } else {
        toast.error(result.message || "登录失败");
      }
    } catch (e: any) {
      toast.error(e.message || "登录请求失败");
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyToken = async () => {
    if (!tokenForm.siteId || !tokenForm.accessToken) return;
    if (isTokenBatchMode) {
      toast.info(
        `检测到 ${parsedApiKeys.length} 个 API Token，批量模式会在添加时逐条校验`,
      );
      return;
    }
    const credentialMode =
      tokenForm.credentialMode === "apikey" ? "apikey" : "session";
    const requestId = ++tokenVerificationRequestRef.current;
    setVerifying(true);
    setVerifyResult(null);
    try {
      const result = await api.verifyToken({
        siteId: tokenForm.siteId,
        accessToken: tokenForm.accessToken,
        platformUserId: tokenForm.platformUserId
          ? parseInt(tokenForm.platformUserId)
          : undefined,
        credentialMode,
        proxyUrl: tokenForm.proxyUrl.trim() || undefined,
      });
      if (tokenVerificationRequestRef.current !== requestId) return;
      setVerifyResult(result);
      if (result.success) {
        if (result.tokenType === "apikey") {
          toast.success(
            `API Token 验证成功（可用模型 ${result.modelCount || 0} 个）`,
          );
        } else {
          toast.success(
            `Session 验证成功: ${result.userInfo?.username || "未知用户"}`,
          );
        }
      } else {
        toast.error(
          normalizeVerifyFailureMessage(result.message || "Token 无效"),
        );
      }
    } catch (e: any) {
      if (tokenVerificationRequestRef.current !== requestId) return;
      toast.error(normalizeVerifyFailureMessage(e?.message));
      setVerifyResult({ success: false, message: e?.message });
    } finally {
      if (tokenVerificationRequestRef.current === requestId) setVerifying(false);
    }
  };

  const handleTokenAdd = async (options: { skipDuplicateCheck?: boolean } = {}) => {
    if (!tokenForm.siteId || !tokenForm.accessToken) return;
    if (
      !isTokenBatchMode &&
      !verifyResult?.success &&
      !tokenForm.skipModelFetch
    ) {
      toast.error("请先验证 Token 成功后再添加账号");
      return;
    }
    const credentialMode =
      tokenForm.credentialMode === "apikey" ? "apikey" : "session";
    const initializationPreset = createIntentPreset;
    // 单条创建前按「站点 + 上游身份」查重：同身份重复新建会得到两条互不相干的连接。
    if (!options.skipDuplicateCheck && !isTokenBatchMode) {
      const platformUserId = tokenForm.platformUserId
        ? Number.parseInt(tokenForm.platformUserId, 10)
        : NaN;
      if (Number.isFinite(platformUserId) && platformUserId > 0) {
        try {
          const lookup = await api.lookupAccounts({
            siteId: tokenForm.siteId,
            platformUserId,
          });
          if ((lookup?.matches?.length ?? 0) > 0) {
            setDuplicateMatches(lookup.matches);
            return;
          }
        } catch {
          // 查重失败不阻断创建：创建接口本身不查重，漏判只会多出一条重复连接（由列表侧清理）。
        }
      }
    }
    setSaving(true);
    try {
      const result = await api.addAccount({
        siteId: tokenForm.siteId,
        username: tokenForm.username.trim() || undefined,
        remark: tokenForm.remark.trim() || undefined,
        accessToken: tokenForm.accessToken,
        accessTokens: isTokenBatchMode ? parsedApiKeys : undefined,
        platformUserId: tokenForm.platformUserId
          ? parseInt(tokenForm.platformUserId)
          : undefined,
        refreshToken:
          isSub2ApiSelected && tokenForm.refreshToken.trim()
            ? tokenForm.refreshToken.trim()
            : undefined,
        tokenExpiresAt:
          isSub2ApiSelected && tokenForm.tokenExpiresAt.trim()
            ? Number.parseInt(tokenForm.tokenExpiresAt.trim(), 10)
            : undefined,
        credentialMode,
        skipModelFetch: tokenForm.skipModelFetch,
        proxyUrl: tokenForm.proxyUrl.trim() || undefined,
      });
      if (result?.batch) {
        onClose();
        const createdCount = Number(result.createdCount) || 0;
        const failedCount = Number(result.failedCount) || 0;
        if (createdCount > 0) {
          toast.success(
            `批量添加完成：成功 ${createdCount}，失败 ${failedCount}`,
          );
        }
        const failedItems = Array.isArray(result.items)
          ? result.items.filter((item: any) => item?.status === "failed")
          : [];
        if (failedItems.length > 0) {
          const firstMessage = failedItems[0]?.message || "创建失败";
          toast.error(`失败 ${failedItems.length} 条：${firstMessage}`);
        }
        onSaved();
        return;
      }
      let seededRecommendedModels = false;
      const recommendedModels = initializationPreset?.recommendedModels || [];
      const createdAccountId = Number(result?.id) || 0;
      const shouldSeedRecommendedModels =
        credentialMode === "apikey" &&
        tokenForm.skipModelFetch &&
        applyCreatePresetModels &&
        recommendedModels.length > 0 &&
        createdAccountId > 0;
      if (shouldSeedRecommendedModels) {
        try {
          await api.addAccountAvailableModels(
            createdAccountId,
            recommendedModels,
          );
          seededRecommendedModels = true;
        } catch (seedErr: any) {
          toast.error(seedErr?.message || "连接已添加，但推荐模型补录失败");
        }
      }
      onClose();
      if (result.queued) {
        toast.info(result.message || "账号已添加，后台正在同步初始化信息。");
      } else if (result.tokenType === "apikey") {
        toast.success("已添加为 API Token 账号（可用于代理转发）");
      } else {
        const parts: string[] = [];
        if (result.usernameDetected) parts.push("用户名已自动识别");
        if (result.apiTokenFound) parts.push("API Token 已自动获取");
        const extra = parts.length ? `（${parts.join("，")}）` : "";
        toast.success(`账号已添加${extra}`);
      }
      if (seededRecommendedModels) {
        toast.success(
          `已补入 ${recommendedModels.length} 个推荐模型并重建路由`,
        );
      }
      onSaved(createdAccountId > 0 ? createdAccountId : undefined);
    } catch (e: any) {
      toast.error(e.message || "添加失败");
    } finally {
      setSaving(false);
    }
  };

  const saveEditPanel = async () => {
    if (!editingAccount) return;
    if (connectionKindChanged && !kindSwitchConfirmed) {
      toast.error("更换连接方式前请先勾选确认");
      return;
    }
    const connectionType = editForm.connectionType;
    const username = editForm.username.trim();
    const password = editForm.password.trim();
    const accessToken = editForm.accessToken.trim();
    const apiToken = editForm.apiToken.trim();
    const existingExtraConfig = parseAccountExtraConfig(editingAccount);
    const autoRelogin = existingExtraConfig.autoRelogin;
    const storedReloginUsername =
      autoRelogin &&
      typeof autoRelogin === "object" &&
      !Array.isArray(autoRelogin)
        ? String(autoRelogin.username || "").trim()
        : "";
    const hasStoredPassword = editingOriginalConnectionType === "password";
    const passwordUsernameChanged =
      hasStoredPassword &&
      !!storedReloginUsername &&
      username !== storedReloginUsername;

    if (connectionType === "apikey" && !accessToken) {
      toast.error("转换为 API Token 类型需要填写上游 API Token");
      return;
    }
    if (connectionType === "session" && !accessToken) {
      toast.error("转换为 Session 类型需要填写 Access Token");
      return;
    }
    if (connectionType === "password") {
      if (!username) {
        toast.error("Password 类型需要填写账号名称");
        return;
      }
      if (!password && (!hasStoredPassword || passwordUsernameChanged)) {
        toast.error("转换为 Password 类型需要填写账号密码");
        return;
      }
    }

    const nextExtraConfig: Record<string, any> = {
      ...existingExtraConfig,
    };
    const platformUserId = editForm.platformUserId.trim()
      ? Number.parseInt(editForm.platformUserId.trim(), 10)
      : null;
    if (platformUserId && Number.isFinite(platformUserId)) {
      nextExtraConfig.platformUserId = platformUserId;
    } else {
      delete nextExtraConfig.platformUserId;
    }
    if (connectionType !== "password") {
      delete nextExtraConfig.autoRelogin;
    }

    setSavingEdit(true);
    try {
      const payload: Record<string, any> = {
        username: username || undefined,
        ...(connectionType === "password" && password ? { password } : {}),
        status: editForm.status,
        checkinEnabled:
          connectionType === "apikey" ? false : editForm.checkinEnabled,
        unitCost: editForm.unitCost.trim()
          ? Number(editForm.unitCost.trim())
          : null,
        remark: editForm.remark.trim() || null,
        credentialMode: connectionType === "apikey" ? "apikey" : "session",
        extraConfig: JSON.stringify(nextExtraConfig),
        isPinned: editForm.isPinned,
        proxyUrl: editForm.proxyUrl.trim() || null,
      };
      const expectedIdentityRevision = Number(editingAccount?.identityRevision);
      if (Number.isFinite(expectedIdentityRevision)) {
        payload.expectedIdentityRevision = expectedIdentityRevision;
      }
      if (connectionType === "apikey") {
        payload.accessToken = "";
        payload.apiToken = accessToken;
      } else if (connectionType === "session") {
        payload.accessToken = accessToken;
        payload.apiToken = apiToken || null;
      }
      if (
        (editingAccount?.site?.platform || "").toLowerCase() === "sub2api" &&
        connectionType !== "apikey"
      ) {
        payload.refreshToken = editForm.refreshToken.trim() || null;
        payload.tokenExpiresAt = editForm.tokenExpiresAt.trim()
          ? Number.parseInt(editForm.tokenExpiresAt.trim(), 10)
          : null;
      }

      await api.updateAccount(editingAccount.id, payload);
      toast.success("账号已更新");
      onClose();
      onSaved();
    } catch (e: any) {
      if (Number(e?.status) === 409) {
        setEditConflict(
          "该连接已被其他窗口修改，已重新加载最新版本；请确认内容后再次保存。",
        );
        toast.error("该连接已被其他窗口修改，请确认后重试");
        // 冲突只刷新数据、保留用户输入，不关闭面板。
        if (onConflictRefresh) onConflictRefresh();
        else onSaved(Number(editingAccount.id) || undefined);
      } else {
        toast.error(e.message || "更新账号失败");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <>
          <CenteredModal
            open={showAdd}
            onClose={closeAddPanel}
            title={ADD_PANEL_TITLE[addKind]}
            maxWidth={860}
            bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
            footer={
              <button onClick={closeAddPanel} className="btn btn-ghost">
                取消
              </button>
            }
          >
            <div className="add-kind-cards" role="radiogroup" aria-label="连接方式">
              {CONNECTION_KIND_CARDS.map((card) => {
                const selected = addKind === card.kind;
                return (
                  <button
                    key={card.kind}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`add-kind-card-${card.kind}`}
                    onClick={() => selectAddKind(card.kind)}
                    className={`add-kind-card${selected ? " is-selected" : ""}`}
                  >
                    <span className="add-kind-card-title">{card.title}</span>
                    <span className="add-kind-card-badge">{card.badge}</span>
                    <span className="add-kind-card-description">
                      {card.description}
                    </span>
                  </button>
                );
              })}
            </div>
            {tokenForm.credentialMode !== "apikey" ? (
              <>
                {addMode === "token" ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div className="info-tip">
                      <div>
                        <div style={{ fontWeight: 600, marginBottom: 4 }}>
                          创建一个会话令牌连接（Session Token / Cookie）
                        </div>
                        <div>
                          <strong>推荐</strong> 使用系统访问令牌（Access
                          Token）；浏览器 Cookie 仅用于兼容场景。
                        </div>
                        <div style={{ marginTop: 2 }}>
                          以 NewAPI 为例：控制台 → 个人设置 → 安全设置 →
                          生成「系统访问令牌」
                        </div>
                        <div
                          style={{
                            opacity: 0.7,
                            borderTop: "1px solid rgba(0,0,0,0.1)",
                            paddingTop: 6,
                            marginTop: 6,
                          }}
                        >
                          获取 Cookie:{" "}
                          <kbd
                            style={{
                              padding: "1px 5px",
                              background: "var(--color-bg-card)",
                              border: "1px solid var(--color-border)",
                              borderRadius: 3,
                              fontSize: 11,
                            }}
                          >
                            F12
                          </kbd>{" "}
                          → Application → Cookie
                        </div>
                        <div style={{ marginTop: 6 }}>
                          <a
                            href={SITE_DOCS_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              fontSize: 12,
                              color: "var(--color-primary)",
                              textDecoration: "underline",
                            }}
                          >
                            查看认证方式与特殊站点说明文档
                          </a>
                        </div>
                      </div>
                    </div>
                    <ModernSelect
                      value={String(tokenForm.siteId)}
                      onChange={(nextValue) => {
                        const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                        setTokenForm((f) => ({ ...f, siteId: nextSiteId }));
                        setVerifyResult(null);
                      }}
                      options={siteSelectOptions}
                      placeholder="选择站点"
                      searchable
                      searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                    />
                    <AccountProxyField
                      value={tokenForm.proxyUrl}
                      onChange={(proxyUrl) => setTokenForm((current) => ({ ...current, proxyUrl }))}
                    />
                    <input
                      placeholder="连接名称（可选）"
                      value={tokenForm.username}
                      onChange={(e) =>
                        setTokenForm((f) => ({
                          ...f,
                          username: e.target.value,
                        }))
                      }
                      style={inputStyle}
                    />
                    <textarea
                      placeholder="备注（可选）"
                      value={tokenForm.remark}
                      onChange={(e) =>
                        setTokenForm((f) => ({
                          ...f,
                          remark: e.target.value,
                        }))
                      }
                      style={{
                        ...inputStyle,
                        minHeight: 64,
                        resize: "vertical" as const,
                      }}
                    />
                    <textarea
                      placeholder="粘贴 Session Access Token 或浏览器 Cookie"
                      value={tokenForm.accessToken}
                      onChange={(e) => {
                        setTokenForm((f) => ({
                          ...f,
                          accessToken: e.target.value.trim(),
                        }));
                        setVerifyResult(null);
                      }}
                      style={{
                        ...inputStyle,
                        fontFamily: "var(--font-mono)",
                        height: 72,
                        resize: "none" as const,
                      }}
                    />
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      <input
                        placeholder="用户 ID（可选）"
                        value={tokenForm.platformUserId}
                        onChange={(e) => {
                          setTokenForm((f) => ({
                            ...f,
                            platformUserId: e.target.value.replace(/\D/g, ""),
                          }));
                          setVerifyResult(null);
                        }}
                        style={inputStyle}
                      />
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        若站点要求 New-Api-User / User-ID，请在这里提前填写。
                      </div>
                    </div>
                    {isSub2ApiSelected && (
                      <>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <input
                            placeholder="Sub2API refresh_token（可选，用于托管自动续期）"
                            value={tokenForm.refreshToken}
                            onChange={(e) =>
                              setTokenForm((f) => ({
                                ...f,
                                refreshToken: e.target.value.trim(),
                              }))
                            }
                            style={{
                              ...inputStyle,
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            可在浏览器控制台执行{" "}
                            <code style={{ fontFamily: "var(--font-mono)" }}>
                              localStorage.getItem('refresh_token')
                            </code>{" "}
                            获取。
                          </div>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <input
                            placeholder="token_expires_at（可选，毫秒时间戳）"
                            value={tokenForm.tokenExpiresAt}
                            onChange={(e) =>
                              setTokenForm((f) => ({
                                ...f,
                                tokenExpiresAt: e.target.value.replace(
                                  /\D/g,
                                  "",
                                ),
                              }))
                            }
                            style={inputStyle}
                          />
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            配置 refresh_token 后，metapi 会在 JWT 临近过期或
                            401 时自动续期并回写新 token。
                          </div>
                        </div>
                      </>
                    )}
                    {verifyResult &&
                      verifyResult.success &&
                      verifyResult.tokenType === "session" && (
                        <div className="alert alert-success animate-scale-in">
                          <div
                            className="alert-title"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <svg
                              width="14"
                              height="14"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                              />
                            </svg>
                            Session 凭证有效（Access Token / Cookie）
                          </div>
                          <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                            <div>
                              用户名:{" "}
                              <strong>
                                {verifyResult.userInfo?.username || "未知"}
                              </strong>
                            </div>
                            {verifyResult.balance && (
                              <div>
                                余额:{" "}
                                <strong>
                                  $
                                  {(verifyResult.balance.balance || 0).toFixed(
                                    2,
                                  )}
                                </strong>
                              </div>
                            )}
                            <div>
                              API Token:{" "}
                              <span
                                style={{
                                  fontWeight: 500,
                                  color: verifyResult.apiToken
                                    ? "var(--color-success)"
                                    : "var(--color-text-muted)",
                                }}
                              >
                                {verifyResult.apiToken ? "已找到" : "未找到"}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      verifyResult.success &&
                      verifyResult.tokenType === "apikey" && (
                        <div className="alert alert-warning animate-scale-in">
                          <div className="alert-title">
                            当前分段仅接受 Session 凭证，请切到「API Token
                            连接」分段创建。
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      !verifyResult.success &&
                      verifyResult.needsUserId && (
                        <div className="alert alert-warning animate-scale-in">
                          <div className="alert-title">
                            此站点要求用户 ID，请补充后重新验证
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      !verifyResult.success &&
                      !verifyResult.needsUserId && (
                        <div className="alert alert-error animate-scale-in">
                          <div className="alert-title">
                            {normalizeVerifyFailureMessage(
                              verifyResult.message,
                            ) || "Token 无效或已过期"}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                              marginTop: 4,
                            }}
                          >
                            {verifyFailureHint || "请检查 Token 是否正确"}
                          </div>
                        </div>
                      )}
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        onClick={handleVerifyToken}
                        disabled={
                          verifying ||
                          !tokenForm.siteId ||
                          !tokenForm.accessToken
                        }
                        className="btn btn-ghost"
                        style={{
                          border: "1px solid var(--color-border)",
                          padding: "8px 14px",
                        }}
                      >
                        {verifying ? (
                          <>
                            <span className="spinner spinner-sm" />
                            验证中...
                          </>
                        ) : (
                          "验证 Token"
                        )}
                      </button>
                      <button
                        onClick={() => handleTokenAdd()}
                        disabled={
                          saving ||
                          !tokenForm.siteId ||
                          !tokenForm.accessToken ||
                          !canAddVerifiedConnection
                        }
                        className="btn btn-success"
                      >
                        {saving ? (
                          <>
                            <span
                              className="spinner spinner-sm"
                              style={{
                                borderTopColor: "white",
                                borderColor: "rgba(255,255,255,0.3)",
                              }}
                            />
                            添加中...
                          </>
                        ) : (
                          "添加连接"
                        )}
                      </button>
                    </div>
                    {!verifyResult?.success && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        {addAccountPrereqHint}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div className="info-tip">
                      {isSub2ApiLoginSelected
                        ? "输入该 Sub2API 站点的登录邮箱和密码，将自动获取会话与 refresh_token"
                        : "输入目标站点的账号密码，将自动登录并获取访问令牌和 API Key"}
                    </div>
                    <ModernSelect
                      value={String(loginForm.siteId)}
                      onChange={(nextValue) => {
                        const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                        setLoginForm((f) => ({ ...f, siteId: nextSiteId }));
                      }}
                      options={siteSelectOptions}
                      placeholder="选择站点"
                      searchable
                      searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                    />
                    <AccountProxyField
                      value={loginForm.proxyUrl}
                      onChange={(proxyUrl) => setLoginForm((current) => ({ ...current, proxyUrl }))}
                    />
                    <input
                      placeholder={isSub2ApiLoginSelected ? "邮箱" : "用户名"}
                      value={loginForm.username}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          username: e.target.value,
                        }))
                      }
                      style={inputStyle}
                    />
                    <input
                      type="password"
                      autoComplete="current-password"
                      placeholder="密码"
                      value={loginForm.password}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          password: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => e.key === "Enter" && handleLoginAdd()}
                      spellCheck={false}
                      style={{
                        ...inputStyle,
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                    <textarea
                      placeholder="备注（可选）"
                      value={loginForm.remark}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          remark: e.target.value,
                        }))
                      }
                      style={{
                        ...inputStyle,
                        minHeight: 64,
                        resize: "vertical" as const,
                      }}
                    />
                    {isSub2ApiLoginSelected && (
                      <div className="info-tip">
                        站点开启验证码或两步验证时，账号密码登录会被拦截，请改用
                        Session Token 添加。
                      </div>
                    )}
                    <button
                      onClick={handleLoginAdd}
                      disabled={
                        saving ||
                        !loginForm.siteId ||
                        !loginForm.username ||
                        !loginForm.password
                      }
                      className="btn btn-success"
                      style={{ alignSelf: "flex-start" }}
                    >
                      {saving ? (
                        <>
                          <span
                            className="spinner spinner-sm"
                            style={{
                              borderTopColor: "white",
                              borderColor: "rgba(255,255,255,0.3)",
                            }}
                          />
                          登录并添加...
                        </>
                      ) : (
                        "登录并添加"
                      )}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <div className="info-tip">
                  API Token
                  连接只用于代理转发，不会自动派生账号令牌。系统会按站点平台能力自动引导到
                  Session 或 API Token 创建流程。
                </div>
                {createIntentPreset && (
                  <div className="alert alert-info animate-scale-in">
                    <div className="alert-title">
                      {createIntentPreset.label}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--color-text-muted)",
                        marginTop: 4,
                        lineHeight: 1.8,
                      }}
                    >
                      <div>{createIntentPreset.description}</div>
                      <div>
                        推荐模型：
                        {createIntentPreset.recommendedModels.join(" / ")}
                      </div>
                      {createIntentPreset.recommendedSkipModelFetch && (
                        <div>
                          建议直接跳过模型验证，先保存 Base URL +
                          Key，再补入推荐模型完成初始化。
                        </div>
                      )}
                    </div>
                    {createIntentPreset.recommendedModels.length > 0 && (
                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 12,
                          cursor: "pointer",
                          marginTop: 8,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={applyCreatePresetModels}
                          onChange={(e) =>
                            setApplyCreatePresetModels(e.target.checked)
                          }
                          style={{ width: 14, height: 14 }}
                        />
                        <span>添加后自动补入推荐模型并重建路由</span>
                      </label>
                    )}
                  </div>
                )}
                <ModernSelect
                  value={String(tokenForm.siteId)}
                  onChange={(nextValue) => {
                    const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                    setTokenForm((f) => ({
                      ...f,
                      siteId: nextSiteId,
                      credentialMode: "apikey",
                    }));
                    setVerifyResult(null);
                    if (
                      createIntentPresetId &&
                      nextSiteId !== tokenForm.siteId
                    ) {
                      setCreateIntentPresetId(null);
                      setApplyCreatePresetModels(false);
                    }
                  }}
                  options={siteSelectOptions}
                  placeholder="选择站点"
                  searchable
                  searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                />
                <AccountProxyField
                  value={tokenForm.proxyUrl}
                  onChange={(proxyUrl) => setTokenForm((current) => ({ ...current, proxyUrl }))}
                />
                <input
                  placeholder="连接名称（可选）"
                  value={tokenForm.username}
                  onChange={(e) =>
                    setTokenForm((f) => ({
                      ...f,
                      username: e.target.value,
                      credentialMode: "apikey",
                    }))
                  }
                  style={inputStyle}
                />
                <textarea
                  placeholder="备注（可选）"
                  value={tokenForm.remark}
                  onChange={(e) =>
                    setTokenForm((f) => ({
                      ...f,
                      remark: e.target.value,
                      credentialMode: "apikey",
                    }))
                  }
                  style={{
                    ...inputStyle,
                    minHeight: 64,
                    resize: "vertical" as const,
                  }}
                />
                <textarea
                  placeholder="粘贴 API Token"
                  value={tokenForm.accessToken}
                  onChange={(e) => {
                    setTokenForm((f) => ({
                      ...f,
                      accessToken: e.target.value,
                      credentialMode: "apikey",
                    }));
                    setVerifyResult(null);
                  }}
                  style={{
                    ...inputStyle,
                    fontFamily: "var(--font-mono)",
                    height: 72,
                    resize: "none" as const,
                  }}
                />
                {parsedApiKeys.length > 0 && (
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    已识别 {parsedApiKeys.length} 个 API Token
                    {isTokenBatchMode
                      ? "，添加时会逐条创建同站点连接并参与轮询"
                      : ""}
                  </div>
                )}
                <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                  支持换行、空格、逗号批量粘贴多个 API Token。
                </div>
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                >
                  <input
                    placeholder="用户 ID（可选）"
                    value={tokenForm.platformUserId}
                    onChange={(e) => {
                      setTokenForm((f) => ({
                        ...f,
                        platformUserId: e.target.value.replace(/\D/g, ""),
                        credentialMode: "apikey",
                      }));
                      setVerifyResult(null);
                    }}
                    style={inputStyle}
                  />
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    若站点要求 New-Api-User / User-ID，请在这里提前填写。
                  </div>
                </div>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 13,
                    cursor: "pointer",
                    alignSelf: "flex-start",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={!!tokenForm.skipModelFetch}
                    onChange={(e) =>
                      setTokenForm((f) => ({
                        ...f,
                        skipModelFetch: e.target.checked,
                      }))
                    }
                    style={{ width: 14, height: 14 }}
                  />
                  <span>跳过模型验证（直接添加 API Token）</span>
                </label>
                {verifyResult &&
                  verifyResult.success &&
                  verifyResult.tokenType === "apikey" && (
                    <div className="alert alert-info animate-scale-in">
                      <div
                        className="alert-title"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <svg
                          width="14"
                          height="14"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"
                          />
                        </svg>
                        API Token 验证成功
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                        <div>
                          可用模型:{" "}
                          <strong>{verifyResult.modelCount} 个</strong>
                        </div>
                        {verifyResult.models && (
                          <div style={{ color: "var(--color-text-muted)" }}>
                            包含: {verifyResult.models.join(", ")}
                            {verifyResult.modelCount > 10 ? " ..." : ""}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  verifyResult.success &&
                  verifyResult.tokenType === "session" && (
                    <div className="alert alert-warning animate-scale-in">
                      <div className="alert-title">
                        当前分段仅接受 API Token，请切到「Session 连接」分段创建。
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  !verifyResult.success &&
                  verifyResult.needsUserId && (
                    <div className="alert alert-warning animate-scale-in">
                      <div className="alert-title">
                        此站点要求用户 ID，请补充后重新验证
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  !verifyResult.success &&
                  !verifyResult.needsUserId && (
                    <div className="alert alert-error animate-scale-in">
                      <div className="alert-title">
                        {normalizeVerifyFailureMessage(verifyResult.message) ||
                          "Token 无效或已过期"}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                          marginTop: 4,
                        }}
                      >
                        {verifyFailureHint || "请检查 Token 是否正确"}
                      </div>
                    </div>
                  )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    onClick={handleVerifyToken}
                    disabled={
                      verifying ||
                      !tokenForm.siteId ||
                      !tokenForm.accessToken ||
                      isTokenBatchMode
                    }
                    className="btn btn-ghost"
                    style={{
                      border: "1px solid var(--color-border)",
                      padding: "8px 14px",
                    }}
                  >
                    {verifying ? (
                      <>
                        <span className="spinner spinner-sm" />
                        验证中...
                      </>
                    ) : isTokenBatchMode ? (
                      "批量添加时校验"
                    ) : (
                      "验证 API Token"
                    )}
                  </button>
                  <button
                    onClick={() => handleTokenAdd()}
                    disabled={
                      saving ||
                      !tokenForm.siteId ||
                      !tokenForm.accessToken ||
                      !canSubmitApiKeyConnection
                    }
                    className="btn btn-success"
                  >
                    {saving ? (
                      <>
                        <span
                          className="spinner spinner-sm"
                          style={{
                            borderTopColor: "white",
                            borderColor: "rgba(255,255,255,0.3)",
                          }}
                        />
                        添加中...
                      </>
                    ) : isTokenBatchMode ? (
                      "批量添加连接"
                    ) : (
                      "添加连接"
                    )}
                  </button>
                </div>
                {!verifyResult?.success && (
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    {isTokenBatchMode
                      ? "批量模式下无需先点验证，提交后会逐条校验并创建。"
                      : addAccountPrereqHint}
                  </div>
                )}
              </div>
            )}
          </CenteredModal>
          <CenteredModal
            open={Boolean(editingAccount)}
            onClose={closeEditPanel}
            title="编辑账号"
            maxWidth={860}
            bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
            footer={
              <>
                <button onClick={closeEditPanel} className="btn btn-ghost">
                  取消
                </button>
                <button
                  onClick={saveEditPanel}
                  disabled={savingEdit || (connectionKindChanged && !kindSwitchConfirmed)}
                  title={
                    connectionKindChanged && !kindSwitchConfirmed
                      ? "请先确认更换连接方式"
                      : undefined
                  }
                  className="btn btn-primary"
                >
                  {savingEdit ? (
                    <>
                      <span
                        className="spinner spinner-sm"
                        style={{
                          borderTopColor: "white",
                          borderColor: "rgba(255,255,255,0.3)",
                        }}
                      />{" "}
                      保存中...
                    </>
                  ) : (
                    "保存修改"
                  )}
                </button>
              </>
            }
          >
            {editConflict ? (
              <div
                role="alert"
                data-testid="account-edit-conflict"
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--color-warning, #d97706)",
                  background: "var(--color-warning-bg, rgba(217,119,6,0.12))",
                  fontSize: 12,
                  color: "var(--color-text-primary)",
                }}
              >
                <span style={{ flex: 1 }}>{editConflict}</span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setEditConflict(null)}
                >
                  知道了
                </button>
              </div>
            ) : null}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                凭证只写不回显，留空表示不修改已保存的凭证。
              </span>
              {onRequestCredentialReplace && editingAccount ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ border: "1px solid var(--color-border)" }}
                  onClick={() => onRequestCredentialReplace(editingAccount)}
                >
                  更换凭据
                </button>
              ) : null}
            </div>
            {editingAccount ? (
              <ResponsiveFormGrid>
                <input
                  placeholder={
                    editForm.connectionType === "password"
                      ? "登录账号"
                      : "连接名称"
                  }
                  value={editForm.username}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      username: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <ModernSelect
                  data-testid="edit-connection-type-select"
                  value={editForm.connectionType}
                  onChange={(value) => {
                    const nextType: EditableConnectionType =
                      value === "apikey" || value === "password"
                        ? value
                        : "session";
                    setEditForm((prev) => ({
                      ...prev,
                      connectionType: nextType,
                      accessToken:
                        nextType === "apikey"
                          ? editingAccount?.apiToken || ""
                          : nextType === "session"
                            ? editingAccount?.accessToken || ""
                            : "",
                      checkinEnabled:
                        nextType === "apikey" ? false : prev.checkinEnabled,
                    }));
                  }}
                  options={[
                    {
                      value: "session",
                      label: "Session",
                      description: "系统访问令牌 / Cookie",
                    },
                    {
                      value: "apikey",
                      label: "API Token",
                      description: "上游模型调用凭证，仅用于代理",
                    },
                    {
                      value: "password",
                      label: "Password",
                      description: "账号密码登录并自动获取令牌",
                    },
                  ]}
                  placeholder="连接类型"
                />
                {connectionKindChanged ? (
                  <div
                    data-testid="edit-kind-switch-notice"
                    style={{
                      gridColumn: "1 / -1",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "1px solid var(--color-warning, #d97706)",
                      background: "var(--color-warning-bg, rgba(217,119,6,0.12))",
                      fontSize: 12,
                    }}
                  >
                    <span>更换连接方式会改写这条连接的身份与凭证语义，保存后立即生效：</span>
                    <ul
                      data-testid="edit-kind-switch-impact"
                      style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 2 }}
                    >
                      <li>
                        连接身份版本 +1：并发的另一处保存会被拒绝，需重新读取后再改。
                      </li>
                      <li>
                        {editForm.connectionType === "apikey"
                          ? "改为仅代理转发：签到、余额刷新、令牌隔离不再对该连接生效。"
                          : originalConnectionType === "apikey"
                            ? "补回完整连接语义：恢复签到与余额刷新，代理仍可用。"
                            : "已保存的令牌按新身份重新归属，旧令牌进入隔离状态。"}
                      </li>
                      <li>影响连接明细的复用，路由会在保存后重建。</li>
                    </ul>
                    <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="checkbox"
                        data-testid="edit-kind-switch-confirm"
                        checked={kindSwitchConfirmed}
                        onChange={(event) => setKindSwitchConfirmed(event.target.checked)}
                      />
                      我确认更换连接方式
                    </label>
                  </div>
                ) : null}

                <ModernSelect
                  value={editForm.status}
                  onChange={(value) =>
                    setEditForm((prev) => ({ ...prev, status: value }))
                  }
                  options={[
                    { value: "active", label: "启用" },
                    { value: "disabled", label: "停用" },
                  ]}
                  placeholder="状态"
                />
                <input
                  placeholder="单位成本（可选）"
                  value={editForm.unitCost}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      unitCost: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <textarea
                  placeholder="备注（可选）"
                  value={editForm.remark}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      remark: e.target.value,
                    }))
                  }
                  style={{
                    ...inputStyle,
                    minHeight: 72,
                    resize: "vertical" as const,
                  }}
                />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    ...inputStyle,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={
                      editForm.connectionType === "apikey"
                        ? false
                        : editForm.checkinEnabled
                    }
                    disabled={editForm.connectionType === "apikey"}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        checkinEnabled: e.target.checked,
                      }))
                    }
                  />
                  {editForm.connectionType === "apikey"
                    ? "API Token 连接不支持签到"
                    : "启用签到"}
                </label>
                {editForm.connectionType === "session" && (
                  <textarea
                    placeholder="粘贴 Session Access Token 或浏览器 Cookie"
                    value={editForm.accessToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        accessToken: e.target.value,
                      }))
                    }
                    style={{
                      ...inputStyle,
                      fontFamily: "var(--font-mono)",
                      minHeight: 86,
                      resize: "vertical" as const,
                    }}
                  />
                )}
                {editForm.connectionType === "apikey" && (
                  <textarea
                    placeholder="粘贴用于模型 / API 调用的上游 API Token"
                    value={editForm.accessToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        accessToken: e.target.value,
                      }))
                    }
                    style={{
                      ...inputStyle,
                      fontFamily: "var(--font-mono)",
                      minHeight: 86,
                      resize: "vertical" as const,
                    }}
                  />
                )}
                {(editForm.connectionType === "session" ||
                  editForm.connectionType === "apikey") && (
                  <input
                    placeholder="管理 API 用户 ID（New-Api-User / User-ID，可选）"
                    value={editForm.platformUserId}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        platformUserId: e.target.value.replace(/\D/g, ""),
                      }))
                    }
                    style={inputStyle}
                  />
                )}
                {editForm.connectionType === "session" && (
                  <input
                    placeholder="默认上游 API Token（可选）"
                    value={editForm.apiToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        apiToken: e.target.value,
                      }))
                    }
                    style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
                  />
                )}
                {editForm.connectionType === "password" && (
                  <input
                    type="password"
                    placeholder={editPasswordPlaceholder}
                    value={editForm.password}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        password: e.target.value,
                      }))
                    }
                    style={inputStyle}
                  />
                )}
                <input
                  placeholder="代理地址（可选，如 http://127.0.0.1:7890）"
                  value={editForm.proxyUrl}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      proxyUrl: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--color-text-muted)",
                    marginTop: -4,
                  }}
                >
                  覆盖站点和系统代理，留空则使用站点设置。支持 http/https/socks5
                  协议。
                </div>
                {(editingAccount?.site?.platform || "").toLowerCase() ===
                  "sub2api" &&
                  editForm.connectionType !== "apikey" && (
                  <>
                    <input
                      placeholder="Sub2API refresh_token（可选）"
                      value={editForm.refreshToken}
                      onChange={(e) =>
                        setEditForm((prev) => ({
                          ...prev,
                          refreshToken: e.target.value,
                        }))
                      }
                      style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
                    />
                    <input
                      placeholder="token_expires_at（可选）"
                      value={editForm.tokenExpiresAt}
                      onChange={(e) =>
                        setEditForm((prev) => ({
                          ...prev,
                          tokenExpiresAt: e.target.value.replace(/\D/g, ""),
                        }))
                      }
                      style={inputStyle}
                    />
                  </>
                )}
              </ResponsiveFormGrid>
            ) : null}
          </CenteredModal>
      <CenteredModal
        open={Boolean(duplicateMatches && duplicateMatches.length > 0)}
        onClose={() => setDuplicateMatches(null)}
        title="已存在相同身份的连接"
        maxWidth={560}
        footer={
          <>
            <button
              className="btn btn-ghost"
              onClick={() => setDuplicateMatches(null)}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              data-testid="duplicate-create-anyway"
              onClick={() => {
                setDuplicateMatches(null);
                void handleTokenAdd({ skipDuplicateCheck: true });
              }}
            >
              仍然新建
            </button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
          <span style={{ color: "var(--color-text-muted)" }}>
            站点与上游身份都与下面的连接相同，重复新建会得到两条互不相干的记录。
          </span>
          <div
            data-testid="duplicate-matches"
            style={{ display: "flex", flexDirection: "column", gap: 8 }}
          >
            {(duplicateMatches || []).map((match) => {
              const statusLabel =
                match.status === "disabled"
                  ? "停用"
                  : match.status === "expired"
                    ? "已过期"
                    : "启用";
              const modeLabel =
                match.credentialMode === "apikey"
                  ? "API Token"
                  : match.credentialMode === "password"
                    ? "账号密码"
                    : "Session";
              return (
                <div
                  key={match.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    border: "1px solid var(--color-border)",
                    borderRadius: 8,
                  }}
                >
                  <span style={{ flex: 1 }}>
                    {match.username || `连接 #${match.id}`} · {statusLabel} · {modeLabel}
                  </span>
                  <button
                    className="btn btn-ghost"
                    data-testid={`duplicate-open-${match.id}`}
                    onClick={() => {
                      const targetId = Number(match.id) || 0;
                      setDuplicateMatches(null);
                      if (targetId > 0 && onOpenAccount) {
                        onClose();
                        onOpenAccount(targetId);
                      }
                    }}
                  >
                    查看并编辑
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </CenteredModal>
    </>
  );
}
