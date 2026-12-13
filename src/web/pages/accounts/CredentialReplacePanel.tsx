import { useEffect, useRef, useState } from "react";
import { api } from "../../api.js";
import CenteredModal from "../../components/CenteredModal.js";
import ResponsiveFormGrid from "../../components/ResponsiveFormGrid.js";
import { useToast } from "../../components/Toast.js";
import { formInputStyle } from "../../components/formStyles.js";
import { normalizeVerifyFailureMessage } from "../helpers/accountVerifyFeedback.js";
import {
  extractPlatformUserId,
  resolveAccountConnectionDisplay,
  resolveAccountDisplayName,
} from "../helpers/accountConnection.js";

type RebindMode = "session" | "password";

/** 写路径并发保护：带上打开面板时的身份版本，服务端不匹配即 409。 */
function buildRevisionGuard(target: any): { expectedIdentityRevision?: number } {
  const revision = Number(target?.identityRevision);
  return Number.isFinite(revision) ? { expectedIdentityRevision: revision } : {};
}

function createRebindForm(
  platformUserId = "",
  mode: RebindMode = "session",
  username = "",
) {
  return {
    mode,
    username,
    password: "",
    accessToken: "",
    platformUserId,
    refreshToken: "",
    tokenExpiresAt: "",
  };
}

type CredentialReplacePanelProps = {
  open: boolean;
  account?: any;
  onClose: () => void;
  onSaved: () => void;
};

export default function CredentialReplacePanel({
  open,
  account,
  onClose,
  onSaved,
}: CredentialReplacePanelProps) {
  const toast = useToast();
  const inputStyle = formInputStyle;
  const accountId = Number(account?.id) || 0;
  const rebindTarget = open ? account || null : null;
  const [rebindForm, setRebindForm] = useState(() => createRebindForm());
  const [rebindVerifyResult, setRebindVerifyResult] = useState<any>(null);
  const [rebindVerifying, setRebindVerifying] = useState(false);
  const [rebindSaving, setRebindSaving] = useState(false);
  const [rebindMode, setRebindMode] = useState<"password" | "token">("token");
  const [rebindLoginForm, setRebindLoginForm] = useState({ email: "", password: "" });
  const lastRebindTargetRef = useRef<any>(null);
  const rebindOperationRef = useRef(0);
  if (rebindTarget) lastRebindTargetRef.current = rebindTarget;
  const activeRebindTarget = rebindTarget || lastRebindTargetRef.current;
  const isRebindSub2Api =
    (activeRebindTarget?.site?.platform || "").toLowerCase() === "sub2api";

  useEffect(() => {
    if (!open || !accountId) return;
    rebindOperationRef.current += 1;
    setRebindSaving(false);
    const target = account;
    const connectionDisplay = resolveAccountConnectionDisplay(target);
    setRebindForm(
      createRebindForm(
        extractPlatformUserId(target),
        connectionDisplay.type === "password" ? "password" : "session",
        target?.username || "",
      ),
    );
    setRebindVerifyResult(null);
    const isSub2ApiSite =
      (target?.site?.platform || "").toLowerCase() === "sub2api";
    setRebindMode(isSub2ApiSite ? "password" : "token");
    const displayName = resolveAccountDisplayName(target) || "";
    setRebindLoginForm({
      email: displayName.includes("@") ? displayName : "",
      password: "",
    });
  }, [open, accountId]);

  const handleClose = () => {
    rebindOperationRef.current += 1;
    setRebindForm(createRebindForm());
    setRebindVerifyResult(null);
    setRebindVerifying(false);
    setRebindSaving(false);
    setRebindLoginForm({ email: "", password: "" });
    onClose();
  };
  const closeRebindPanel = handleClose;

  const handlePasswordRebind = async () => {
    if (!rebindTarget) return;
    const email = rebindLoginForm.email.trim();
    const password = rebindLoginForm.password;
    if (!email || !password) {
      toast.error("请输入站点邮箱和密码");
      return;
    }
    const operation = ++rebindOperationRef.current;
    setRebindSaving(true);
    try {
      const result = await api.loginAccount({
        accountId: rebindTarget.id,
        siteId: rebindTarget.siteId,
        username: email,
        password,
      });
      if (operation !== rebindOperationRef.current) { void onSaved(); return; }
      if (!result?.success) {
        toast.error(result?.message || "登录失败");
        return;
      }
      if (result.account?.id && result.account.id !== rebindTarget.id) {
        toast.info(
          `登录成功，但站点返回的账号对应新建记录（ID ${result.account.id}），当前记录未复用，请在列表中确认`,
        );
      } else {
        toast.success("已用邮箱密码更换凭据，会话与 refresh_token 均已更新");
      }
      handleClose();
      onSaved();
    } catch (e: any) {
      if (operation === rebindOperationRef.current) toast.error(e?.message || "登录失败");
    } finally {
      if (operation === rebindOperationRef.current) setRebindSaving(false);
    }
  };

  const handleVerifyRebindToken = async () => {
    if (!rebindTarget || !rebindForm.accessToken.trim()) return;
    setRebindVerifying(true);
    setRebindVerifyResult(null);
    try {
      const result = await api.verifyToken({
        siteId: rebindTarget.siteId,
        accessToken: rebindForm.accessToken.trim(),
        platformUserId: rebindForm.platformUserId
          ? Number.parseInt(rebindForm.platformUserId, 10)
          : undefined,
        credentialMode: "session",
      });
      setRebindVerifyResult(result);
      if (result.success && result.tokenType === "session") {
        toast.success("Session Token 验证成功，可以保存");
      } else if (result.success && result.tokenType !== "session") {
        toast.error("当前是 API Token，不是 Session Token");
      } else {
        toast.error(
          normalizeVerifyFailureMessage(result.message || "Token 无效"),
        );
      }
    } catch (e: any) {
      toast.error(normalizeVerifyFailureMessage(e?.message));
      setRebindVerifyResult({ success: false, message: e?.message });
    } finally {
      setRebindVerifying(false);
    }
  };

  const handleSubmitPasswordRebind = async () => {
    if (!rebindTarget) return;
    const username = rebindForm.username.trim();
    const password = rebindForm.password;
    const hasStoredPassword =
      resolveAccountConnectionDisplay(rebindTarget).type === "password";
    if (!username) {
      toast.error("请输入登录账号");
      return;
    }
    if (password.length === 0 && !hasStoredPassword) {
      toast.error("请输入账号密码");
      return;
    }

    const revisionGuard = buildRevisionGuard(rebindTarget);
    setRebindSaving(true);
    try {
      await api.rebindAccountPassword(rebindTarget.id, {
        username,
        ...(password.length > 0 ? { password } : {}),
        ...revisionGuard,
      });
      toast.success("账号密码重新授权成功，状态已恢复");
      handleClose();
      onSaved();
    } catch (e: any) {
      if (Number(e?.status) === 409) {
        toast.error("该连接已被其他窗口修改，请重新打开后重试");
        handleClose();
        onSaved();
      } else {
        toast.error(e.message || "账号密码重新授权失败");
      }
    } finally {
      setRebindSaving(false);
    }
  };

  const handleSubmitRebind = async () => {
    if (!rebindTarget || !rebindForm.accessToken.trim()) return;
    if (
      !(
        rebindVerifyResult?.success &&
        rebindVerifyResult?.tokenType === "session"
      )
    ) {
      toast.error("请先验证新的 Session Token 成功");
      return;
    }
    const isSub2ApiRebindTarget =
      (rebindTarget?.site?.platform || "").toLowerCase() === "sub2api";
    const revisionGuard = buildRevisionGuard(rebindTarget);
    setRebindSaving(true);
    try {
      await api.rebindAccountSession(rebindTarget.id, {
        accessToken: rebindForm.accessToken.trim(),
        platformUserId: rebindForm.platformUserId
          ? Number.parseInt(rebindForm.platformUserId, 10)
          : undefined,
        refreshToken:
          isSub2ApiRebindTarget && rebindForm.refreshToken.trim()
            ? rebindForm.refreshToken.trim()
            : undefined,
        tokenExpiresAt:
          isSub2ApiRebindTarget && rebindForm.tokenExpiresAt.trim()
            ? Number.parseInt(rebindForm.tokenExpiresAt, 10)
            : undefined,
        ...revisionGuard,
      });
      toast.success("凭据已更换，状态已恢复");
      handleClose();
      onSaved();
    } catch (e: any) {
      if (Number(e?.status) === 409) {
        toast.error("该连接已被其他窗口修改，请重新打开后重试");
        handleClose();
        onSaved();
      } else {
        toast.error(e.message || "更换凭据失败");
      }
    } finally {
      setRebindSaving(false);
    }
  };

  return (
    <>
            <CenteredModal
              open={Boolean(rebindTarget)}
              onClose={closeRebindPanel}
              title="更换凭据"
              maxWidth={820}
              bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
              footer={
                <button onClick={closeRebindPanel} className="btn btn-ghost">
                  取消
                </button>
              }
            >
              {activeRebindTarget ? (
                <>
                  {(!isRebindSub2Api || rebindMode === "token") && (
                  <div
                    role="tablist"
                    aria-label="重新授权方式"
                    style={{
                      display: "inline-flex",
                      alignSelf: "flex-start",
                      padding: 3,
                      gap: 3,
                      background: "var(--color-bg)",
                      border: "1px solid var(--color-border-light)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    {(
                      [
                        { value: "password", label: "账号密码" },
                        { value: "session", label: "Session Token" },
                      ] as Array<{ value: RebindMode; label: string }>
                    ).map((option) => {
                      const active = rebindForm.mode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setRebindForm((prev) => ({
                              ...prev,
                              mode: option.value,
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={{
                            minHeight: 32,
                            padding: "6px 12px",
                            border: "none",
                            borderRadius: 6,
                            cursor: "pointer",
                            fontSize: 12,
                            fontWeight: 600,
                            background: active
                              ? "var(--color-bg-card)"
                              : "transparent",
                            color: active
                              ? "var(--color-primary)"
                              : "var(--color-text-muted)",
                            boxShadow: active ? "var(--shadow-sm)" : "none",
                          }}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                  )}
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--color-text-muted)",
                    }}
                  >
                    连接: {resolveAccountDisplayName(activeRebindTarget)} @{" "}
                    {activeRebindTarget.site?.name || "-"}。
                    {isRebindSub2Api && rebindMode === "password"
                      ? "输入该站点的登录邮箱和密码，登录成功后会自动更新会话与 refresh_token。"
                      : "请粘贴新的 Session Token，验证成功后再绑定。"}
                  </div>

                  {isRebindSub2Api && (
                    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                      <button
                        disabled={rebindSaving}
                        onClick={() => setRebindMode("password")}
                        className={
                          rebindMode === "password"
                            ? "btn btn-primary"
                            : "btn btn-ghost"
                        }
                        style={
                          rebindMode === "password"
                            ? undefined
                            : { border: "1px solid var(--color-border)" }
                        }
                      >
                        邮箱密码
                      </button>
                      <button
                        disabled={rebindSaving}
                        onClick={() => setRebindMode("token")}
                        className={
                          rebindMode === "token"
                            ? "btn btn-primary"
                            : "btn btn-ghost"
                        }
                        style={
                          rebindMode === "token"
                            ? undefined
                            : { border: "1px solid var(--color-border)" }
                        }
                      >
                        Session Token
                      </button>
                    </div>
                  )}

                  {isRebindSub2Api && rebindMode === "password" && (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                          gap: 10,
                          marginBottom: 4,
                        }}
                      >
                        <input
                          placeholder="站点登录邮箱"
                          value={rebindLoginForm.email}
                          onChange={(e) =>
                            setRebindLoginForm((prev) => ({
                              ...prev,
                              email: e.target.value,
                            }))
                          }
                          spellCheck={false}
                          style={inputStyle}
                        />
                        <input
                          type="password"
                          autoComplete="current-password"
                          placeholder="登录密码"
                          value={rebindLoginForm.password}
                          onChange={(e) =>
                            setRebindLoginForm((prev) => ({
                              ...prev,
                              password: e.target.value,
                            }))
                          }
                          spellCheck={false}
                          style={{
                            ...inputStyle,
                            fontFamily: "var(--font-mono)",
                          }}
                        />
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                          marginBottom: 10,
                        }}
                      >
                        密码会加密保存在账号配置里，用于会话过期时自动重登；站点开启验证码或两步验证时请改用
                        Session Token。
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          onClick={handlePasswordRebind}
                          disabled={
                            rebindSaving ||
                            !rebindLoginForm.email.trim() ||
                            !rebindLoginForm.password
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              登录中...
                            </>
                          ) : (
                            "登录并更换凭据"
                          )}
                        </button>
                      </div>
                    </>
                  )}

                  {(!isRebindSub2Api || rebindMode === "token") && (
                    <>
                      {rebindForm.mode === "password" ? (

                    <>
                      <ResponsiveFormGrid>
                        <input
                          placeholder="登录账号"
                          value={rebindForm.username}
                          onChange={(e) =>
                            setRebindForm((prev) => ({
                              ...prev,
                              username: e.target.value,
                            }))
                          }
                          style={inputStyle}
                        />
                        <input
                          type="password"
                          placeholder="账号密码（留空则使用已保存密码）"
                          value={rebindForm.password}
                          onChange={(e) =>
                            setRebindForm((prev) => ({
                              ...prev,
                              password: e.target.value,
                            }))
                          }
                          style={inputStyle}
                        />
                      </ResponsiveFormGrid>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        登录成功后会更新 Session Token、刷新令牌和 API
                        Token，并继续保存加密密码用于自动重登录。
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={handleSubmitPasswordRebind}
                          disabled={
                            rebindSaving || !rebindForm.username.trim()
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              重新登录中...
                            </>
                          ) : (
                            "使用账号密码重新授权"
                          )}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <ResponsiveFormGrid>
                        <textarea
                          placeholder="粘贴新的 Session Token"
                          value={rebindForm.accessToken}
                          onChange={(e) => {
                            setRebindForm((prev) => ({
                              ...prev,
                              accessToken: e.target.value.trim(),
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={{
                            ...inputStyle,
                            fontFamily: "var(--font-mono)",
                            height: 74,
                            resize: "none" as const,
                          }}
                        />
                        <input
                          placeholder="用户 ID（可选）"
                          value={rebindForm.platformUserId}
                          onChange={(e) => {
                            setRebindForm((prev) => ({
                              ...prev,
                              platformUserId: e.target.value.replace(/\D/g, ""),
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={inputStyle}
                        />
                      </ResponsiveFormGrid>
                      {isRebindSub2Api && (
                        <>
                          <ResponsiveFormGrid>
                            <input
                              placeholder="Sub2API refresh_token（可选）"
                              value={rebindForm.refreshToken}
                              onChange={(e) =>
                                setRebindForm((prev) => ({
                                  ...prev,
                                  refreshToken: e.target.value.trim(),
                                }))
                              }
                              style={{
                                ...inputStyle,
                                fontFamily: "var(--font-mono)",
                              }}
                            />
                            <input
                              placeholder="token_expires_at（可选）"
                              value={rebindForm.tokenExpiresAt}
                              onChange={(e) =>
                                setRebindForm((prev) => ({
                                  ...prev,
                                  tokenExpiresAt: e.target.value.replace(/\D/g, ""),
                                }))
                              }
                              style={inputStyle}
                            />
                          </ResponsiveFormGrid>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            留空将保持原有 refresh_token
                            不变。配置后可用于托管自动续期。
                          </div>
                        </>
                      )}

                      {rebindVerifyResult &&
                        rebindVerifyResult.success &&
                        rebindVerifyResult.tokenType === "session" && (
                          <div className="alert alert-success animate-scale-in">
                            <div className="alert-title">Session Token 有效</div>
                            <div style={{ fontSize: 12, marginTop: 4 }}>
                              用户:{" "}
                              {rebindVerifyResult.userInfo?.username || "未知"}
                              {rebindVerifyResult.apiToken ? "，已识别 API Token" : ""}
                            </div>
                          </div>
                        )}
                      {rebindVerifyResult &&
                        (!rebindVerifyResult.success ||
                          rebindVerifyResult.tokenType !== "session") && (
                          <div className="alert alert-error animate-scale-in">
                            <div className="alert-title">
                              {rebindVerifyResult.message ||
                                "Token 无效或类型不正确"}
                            </div>
                          </div>
                        )}

                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          onClick={handleVerifyRebindToken}
                          disabled={
                            rebindVerifying || !rebindForm.accessToken.trim()
                          }
                          className="btn btn-ghost"
                          style={{ border: "1px solid var(--color-border)" }}
                        >
                          {rebindVerifying ? (
                            <>
                              <span className="spinner spinner-sm" />
                              验证中...
                            </>
                          ) : (
                            "验证 Token"
                          )}
                        </button>
                        <button
                          onClick={handleSubmitRebind}
                          disabled={
                            rebindSaving ||
                            !(
                              rebindVerifyResult?.success &&
                              rebindVerifyResult?.tokenType === "session"
                            )
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              绑定中...
                            </>
                          ) : (
                            "确认更换凭据"
                          )}
                        </button>
                      </div>
                    </>
                  )}
                    </>
                  )}
                </>
              ) : null}
            </CenteredModal>
    </>
  );
}
