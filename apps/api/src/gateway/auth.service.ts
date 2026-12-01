import {
  AuthClaims,
  AuthContextResponse,
  SwitchTenantInput,
  roleCapabilities,
} from "@weave-order/schema";
import type {
  ApiToken,
  AuthMeResponse,
  CredentialContext,
  Membership,
  TenantChoicesResponse,
  TokenScope,
} from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { isKernelError } from "../kernel";
import { openKernelScope } from "../kernel/tenant-scope";
import type { TenantPool } from "../kernel/tenant-scope";
import { authError } from "../auth/errors";
import { PersonalAccessService } from "../auth/personal-access.service";
import type { SessionRecord, SessionService } from "./session.service";

/**
 * 认证后的租户作用域。
 *
 * 一条请求 = 一条独占连接 + 绑定 tenantId 的内核；请求结束必须 release()。
 * 所有业务读写都发生在 `app.tenant_id` 已设置的会话里（铁律 G4）。
 */
export interface TenantScope {
  kernel: Kernel;
  release(): Promise<void>;
}

/** 认证结果：OIDC 令牌没有作用域；PAT 带上作用域与凭据视图。 */
export interface AuthenticatedIdentity {
  claims: AuthClaims;
  membership: Membership;
  credential?: CredentialContext;
  tokenScopes?: TokenScope[];
  tokenView?: ApiToken;
  /** 会话凭据（Cookie）解析出的 sid；OIDC / PAT 请求没有。 */
  sid?: string;
}

/** Authentication results are the only source of credential provenance. */
export function credentialOf(identity: AuthenticatedIdentity): CredentialContext {
  if (!identity.credential) throw authError("INVALID_TOKEN", "缺少凭据来源");
  return identity.credential;
}

/** 会话凭据的形态：网关中间件把 Cookie 归一成 `Bearer session:<sid>`。 */
export const SESSION_CREDENTIAL_PREFIX = "session:";

export interface AuthResponse<T> {
  body: T;
  /** 非空时网关要给浏览器下发/更新会话 Cookie。 */
  sid: string | null;
}

export class AuthService {
  constructor(
    private readonly pool: TenantPool,
    private readonly verifier: { verify(token: string): Promise<AuthClaims> },
    /** 平台/控制面连接：只用于把 (sub) 映射到本地 membership。 */
    private readonly directory: Kernel,
    /** 个人访问凭据（CLI / agent）：与 OIDC 共用同一条 membership → 租户链路。 */
    private readonly personalTokens: PersonalAccessService,
    /** 租户会话（Redis / 进程内）。`tenant_id` 只存在于会话里，前端拿不到。 */
    private readonly sessions: SessionService,
  ) {}

  private bearer(header: string | undefined): string {
    const match = /^Bearer\s+(.+)$/i.exec(header ?? "");
    if (!match?.[1]) {
      throw authError("AUTH_REQUIRED", "缺少 Bearer 令牌");
    }
    return match[1];
  }

  /** `Bearer session:<sid>` → sid；其他凭据返回 null。 */
  private sessionCredential(token: string): string | null {
    if (!token.startsWith(SESSION_CREDENTIAL_PREFIX)) return null;
    const sid = token.slice(SESSION_CREDENTIAL_PREFIX.length).trim();
    return sid.length > 0 ? sid : null;
  }

  private claimsForSession(record: SessionRecord): AuthClaims {
    return AuthClaims.parse({
      sub: record.sub,
      org: null,
      name: record.name,
      email: record.email,
      issuer: "weave-order",
      audience: "tenant-session",
      // 会话有效期由 Redis TTL 判定；exp 只满足契约形状。
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    });
  }

  /**
   * 业务请求的身份解析。
   *
   * 顺序：会话 Cookie → PAT（`wo_`）→ Casdoor OIDC。
   * 会话路径每个请求都重新 `resolveMembership(sub, tenantId)`，所以成员被停用、
   * 角色被调整会立刻生效，不需要等会话过期。
   */
  async authenticate(header: string | undefined): Promise<AuthenticatedIdentity> {
    const token = this.bearer(header);

    const sid = this.sessionCredential(token);
    if (sid) {
      const record = await this.sessions.read(sid);
      if (!record) {
        throw authError("AUTH_REQUIRED", "会话已过期，请重新登录");
      }
      if (!record.tenantId) {
        throw authError("TENANT_REQUIRED", "该账号属于多个公司，请先选择公司");
      }
      const membership = await this.resolveOrThrow(record.sub, record.tenantId);
      return {
        claims: this.claimsForSession(record),
        membership,
        sid,
        credential: { source: "SESSION" },
      };
    }

    // 个人访问凭据：直接绑定 membership，不再走 (sub, org) 目录查询。
    if (token.startsWith("wo_")) {
      const verified = await this.personalTokens.verify(token);
      if (!verified) {
        throw authError("INVALID_TOKEN", "凭据无效，请重新执行 weave login");
      }
      const membership = verified.membership;
      if (membership.status !== "ACTIVE") {
        throw authError("INVALID_TOKEN", "成员身份未启用");
      }
      const claims = AuthClaims.parse({
        sub: membership.subject,
        org: membership.casdoorOrg,
        name: null,
        email: null,
        issuer: "weave-order",
        audience: "personal-access-token",
        // PAT 的有效期由 api_tokens.expires_at 判定；这里的 exp 只满足契约。
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      });
      return {
        claims,
        membership,
        tokenScopes: verified.scopes,
        tokenView: verified.token,
        credential: { source: "PAT", tokenId: verified.token.id, scopes: verified.scopes },
      };
    }

    const claims = await this.verifier.verify(token);
    const membership = await this.resolveOidcMembership(claims);
    return { claims, membership, credential: { source: "OIDC" } };
  }

  /**
   * OIDC 直连（没有会话）时的租户解析：只有「恰好 1 条 ACTIVE」才自动绑定。
   * 多租户账号必须显式走 `/api/auth/me` → `/api/auth/switch`。
   */
  private async resolveOidcMembership(claims: AuthClaims): Promise<Membership> {
    const choices = await this.directory.tenancy.listTenantChoices(claims.sub);
    if (choices.length === 0) {
      throw authError("NO_MEMBERSHIP", "该账号还没有加入任何公司");
    }
    const active = choices.filter((choice) => choice.membershipStatus === "ACTIVE");
    if (active.length > 1) {
      throw authError("TENANT_REQUIRED", "该账号属于多个公司，请先选择公司");
    }
    if (active.length === 0 || active[0]?.available !== true) {
      throw authError("TENANT_UNAVAILABLE", "你在该公司的权限已不可用，请重新登录");
    }
    return this.directory.tenancy.resolveSoleMembership(claims.sub, claims.org);
  }

  private async resolveOrThrow(subject: string, tenantId: string): Promise<Membership> {
    try {
      return await this.directory.tenancy.resolveMembership(subject, tenantId);
    } catch (error) {
      if (isKernelError(error) && error.code === "PERMISSION_DENIED") {
        throw authError("TENANT_UNAVAILABLE", "你在该公司的权限已被收回，请重新选择公司");
      }
      throw error;
    }
  }

  private choicesBody(
    subject: string,
    name: string | null,
    email: string | null,
    choices: TenantChoicesResponse["tenants"],
  ): TenantChoicesResponse {
    return {
      status: "MULTI_TENANT",
      subject,
      name,
      email,
      tenants: choices,
    };
  }

  /**
   * `GET /api/auth/me`：
   * - 已绑定租户 → `AuthContextResponse`（单租户自动进入，或已经选过）；
   * - 已认证未选租户 → `TenantChoicesResponse`（前端渲染选择页）；
   * - 一条 ACTIVE 都没有 → 403 `NO_MEMBERSHIP`（前端渲染「未加入公司」页）。
   *
   * 绑定的租户如果中途不可用，这里不直接 403，而是退回选择页并重新签发
   * 一个未绑定会话：用户能看到「权限已被收回」，而不是撞上一句裸 403。
   */
  async me(header: string | undefined, sid: string | null): Promise<AuthResponse<AuthMeResponse>> {
    const token = this.bearer(header);

    if (token.startsWith("wo_")) {
      const identity = await this.authenticate(header);
      return { body: await this.contextBody(identity), sid: null };
    }

    // 会话凭据：读记录，再按记录里的 tenantId 重新校验 membership。
    const fromSession = this.sessionCredential(token);
    if (fromSession) {
      const record = await this.sessions.read(fromSession);
      if (!record) throw authError("AUTH_REQUIRED", "会话已过期，请重新登录");
      if (!record.tenantId) {
        return { body: await this.chooserBody(record.sub, record.name, record.email), sid };
      }
      try {
        const membership = await this.directory.tenancy.resolveMembership(
          record.sub,
          record.tenantId,
        );
        await this.syncProfile(record, membership.tenantId);
        const next = await this.sessions.read(fromSession);
        return {
          body: await this.contextBody({
            claims: this.claimsForSession(next ?? record),
            membership,
            sid: fromSession,
          }),
          sid,
        };
      } catch (error) {
        if (!isKernelError(error) || error.code !== "PERMISSION_DENIED") throw error;
        // 权限被收回：解绑并回退到选择页（或零租户错误）。
        const rebound = await this.sessions.rebind(fromSession, record, { tenantId: null });
        return {
          body: await this.chooserBody(record.sub, record.name, record.email),
          sid: rebound.sid,
        };
      }
    }

    // Casdoor OIDC：首次登录可能还没有会话，这里补建一条。
    const claims = await this.verifier.verify(token);
    const choices = await this.directory.tenancy.listTenantChoices(claims.sub);
    if (choices.length === 0) {
      throw authError("NO_MEMBERSHIP", "该账号还没有加入任何公司");
    }
    const active = choices.filter((choice) => choice.membershipStatus === "ACTIVE");
    // 只有「恰好一家且可进入」才自动绑定；0 家可用（全停用 / 全关闭）时要让
    // 用户看到原因（可见不可进），而不是伪装成单租户直接进一个关闭的公司。
    const autoBind = active.length === 1 && active[0]?.available === true;
    if (!autoBind) {
      const session = await this.sessions.create({
        sub: claims.sub,
        name: claims.name,
        email: claims.email,
        tenantId: null,
      });
      return {
        body: this.choicesBody(claims.sub, claims.name, claims.email, choices),
        sid: session.sid,
      };
    }
    const membership = await this.directory.tenancy.resolveSoleMembership(claims.sub, claims.org);
    await this.syncProfile(
      { sub: claims.sub, name: claims.name, email: claims.email },
      membership.tenantId,
    );
    const session = await this.sessions.create({
      sub: claims.sub,
      name: claims.name,
      email: claims.email,
      tenantId: membership.tenantId,
    });
    const body = await this.contextBody({
      claims: this.claimsForSession(session.record),
      membership,
      sid: session.sid,
    });
    return { body, sid: session.sid };
  }

  /**
   * 只验签、不要求已有成员身份。
   *
   * 唯一用途是开通：新老板第一次进来时业务库里还没有他的 membership，
   * 只要令牌可信就允许他领取开通链接。除开通外不要使用——业务请求必须走
   * `authenticate()` 拿到租户上下文。
   */
  async verifyClaims(header: string | undefined): Promise<AuthClaims> {
    const token = this.bearer(header);
    if (token.startsWith("wo_")) {
      throw authError("INVALID_TOKEN", "开通请先登录，再打开开通链接");
    }

    /*
     * 网关中间件把会话 Cookie 归一成 `Bearer session:<sid>`（见
     * `session-credential.middleware.ts`）。开通/邀请预览只需要「谁在操作」，
     * 直接把会话身份交出去即可；把这个内部串丢给 OIDC 验签器会让 jose 抛
     * `Invalid Compact JWS`，用户看到的是技术错误串（WAN-148）。
     */
    const sid = this.sessionCredential(token);
    if (sid) {
      const record = await this.sessions.read(sid);
      if (!record) {
        throw authError("AUTH_REQUIRED", "登录已过期，请重新登录后再打开链接");
      }
      return this.claimsForSession(record);
    }

    return this.verifier.verify(token);
  }

  private async chooserBody(
    subject: string,
    name: string | null,
    email: string | null,
  ): Promise<TenantChoicesResponse> {
    const choices = await this.directory.tenancy.listTenantChoices(subject);
    if (choices.length === 0) {
      throw authError("NO_MEMBERSHIP", "该账号还没有加入任何公司");
    }
    return this.choicesBody(subject, name, email, choices);
  }

  /**
   * 把登录 claims 里的姓名 / 邮箱落到 membership。
   *
   * Casdoor 是姓名的唯一来源，而业务读（客户负责人、成员表）发生在租户会话里、
   * 不能回调 IdP，所以每次 `/api/auth/me` 顺带刷新这份副本（WAN-151）。
   * 失败只记日志：展示名是副本，读侧已有兜底，不该因为它让登录失败。
   */
  private async syncProfile(
    source: { sub: string; name: string | null; email: string | null },
    tenantId: string,
  ): Promise<void> {
    try {
      await this.directory.tenancy.syncMemberProfile(source.sub, tenantId, {
        displayName: source.name,
        email: source.email,
      });
    } catch (error) {
      console.warn(`[auth] 同步成员展示名失败（不影响登录）：${tenantId}`, error);
    }
  }

  private async contextBody(identity: AuthenticatedIdentity): Promise<AuthContextResponse> {
    const tenant = await this.directory.tenancy.getTenant(identity.membership.tenantId);
    return AuthContextResponse.parse({
      subject: identity.claims.sub,
      name: identity.claims.name,
      email: identity.claims.email,
      tenant,
      membership: identity.membership,
      // 能力在服务端一次算好：前端只按数组显隐，避免第二份角色规则。
      capabilities: roleCapabilities(identity.membership),
    });
  }

  /**
   * `GET /api/auth/tenants`：只读选择列表。
   * 恒返回该 subject 自己的成员关系，`PAT` 也允许读（agent 需要知道自己的绑定）。
   */
  async tenants(
    header: string | undefined,
    sid: string | null,
  ): Promise<AuthResponse<TenantChoicesResponse>> {
    const token = this.bearer(header);
    if (token.startsWith("wo_")) {
      const identity = await this.authenticate(header);
      // PAT 绑定单条 membership：列表只回这一条，字段与真实选择器同形。
      const choices = await this.directory.tenancy.listTenantChoices(identity.claims.sub);
      const bound = choices.find((choice) => choice.tenantId === identity.membership.tenantId);
      return {
        body: this.choicesBody(identity.claims.sub, null, null, bound ? [bound] : []),
        sid: null,
      };
    }
    const subject = await this.subjectOf(token);
    const record = await this.sessionRecordFor(token, sid);
    return {
      body: await this.chooserBody(subject, record?.name ?? null, record?.email ?? null),
      sid,
    };
  }

  /** 取凭据对应的 subject：会话优先，其次 OIDC。 */
  private async subjectOf(token: string): Promise<string> {
    const fromSession = this.sessionCredential(token);
    if (fromSession) {
      const record = await this.sessions.read(fromSession);
      if (!record) throw authError("AUTH_REQUIRED", "会话已过期，请重新登录");
      return record.sub;
    }
    const claims = await this.verifier.verify(token);
    return claims.sub;
  }

  private async sessionRecordFor(token: string, sid: string | null): Promise<SessionRecord | null> {
    const fromSession = this.sessionCredential(token);
    if (fromSession) return this.sessions.read(fromSession);
    if (sid) return this.sessions.read(sid);
    return null;
  }

  /**
   * `POST /api/auth/switch`：选择 / 切换租户。
   *
   * - 身份必须来自会话或 OIDC；PAT 一律拒绝（agent 不能借切换扩大租户范围）。
   * - 目标必须有一条 ACTIVE membership，否则 403，且不区分「不存在」与「无权限」。
   * - 切换成功重新签发 sid（防会话固定），先审计再换绑：审计失败切换也失败。
   */
  async switchTenant(
    header: string | undefined,
    sid: string | null,
    body: unknown,
  ): Promise<AuthResponse<AuthContextResponse>> {
    const input = SwitchTenantInput.parse(body);
    const token = this.bearer(header);
    if (token.startsWith("wo_")) {
      throw authError("SCOPE_REQUIRED", "个人访问凭据已绑定单一公司，不能切换租户");
    }

    const fromSession = this.sessionCredential(token);
    let record: SessionRecord | null = null;
    let claims: AuthClaims | null = null;
    if (fromSession) {
      record = await this.sessions.read(fromSession);
      if (!record) throw authError("AUTH_REQUIRED", "会话已过期，请重新登录");
    } else {
      claims = await this.verifier.verify(token);
    }
    const subject = record?.sub ?? claims?.sub;
    if (!subject) throw authError("AUTH_REQUIRED", "缺少身份凭据");

    const fromTenantId = record?.tenantId ?? null;
    let membership: Membership;
    try {
      membership = await this.directory.tenancy.resolveMembership(subject, input.tenantId);
    } catch (error) {
      if (isKernelError(error) && error.code === "PERMISSION_DENIED") {
        // 拒绝也留痕（落在 from 租户）；没有 from 时不猜租户，避免把噪声写进别人的账本。
        await this.directory.tenancy.recordTenantSwitch({
          subject,
          fromTenantId,
          toTenantId: input.tenantId,
          membershipId: null,
          result: "DENIED",
        });
        throw authError("TENANT_UNAVAILABLE", "你没有这家公司的权限，请确认后重新选择");
      }
      throw error;
    }

    // 审计先于会话换绑：审计写不进去，就不允许「切了但没记」。
    await this.directory.tenancy.recordTenantSwitch({
      subject,
      fromTenantId,
      toTenantId: membership.tenantId,
      membershipId: membership.id,
      result: "ALLOWED",
    });
    await this.syncProfile(
      {
        sub: subject,
        name: record?.name ?? claims?.name ?? null,
        email: record?.email ?? claims?.email ?? null,
      },
      membership.tenantId,
    );

    const base: SessionRecord = record ?? {
      sub: subject,
      name: claims?.name ?? null,
      email: claims?.email ?? null,
      tenantId: null,
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
    const rebound = await this.sessions.rebind(fromSession ?? sid, base, {
      tenantId: membership.tenantId,
    });
    const context = await this.contextBody({
      claims: this.claimsForSession(rebound.record),
      membership,
      sid: rebound.sid,
    });
    return { body: context, sid: rebound.sid };
  }

  /**
   * 仅 dev 模式：把当前浏览器切到指定 subject 的租户会话。
   *
   * 只由 `DevPersonasController` 调用（非 dev 模式该控制器不注册）。
   * 与 `/api/auth/switch` 同一条安全路径：先 `resolveOrThrow` 重查库里
   * 真实 membership，再换绑一把全新 sid；旧 sid 立即销毁，避免两个标签页
   * 各自以为是不同角色。客户端只需要 personaKey，tenantId 由服务端注入。
   */
  async openPersonaSession(
    currentSid: string | null,
    input: { subject: string; tenantId: string },
  ): Promise<AuthResponse<AuthContextResponse>> {
    const membership = await this.resolveOrThrow(input.subject, input.tenantId);
    await this.sessions.destroy(currentSid);
    const session = await this.sessions.create({
      sub: input.subject,
      // 与 dev 令牌验签器保持同样的展示值，切角色后顶栏名字不会跳。
      name: input.subject,
      email: `${input.subject}@dev.local`,
      tenantId: membership.tenantId,
    });
    return {
      body: await this.contextBody({
        claims: this.claimsForSession(session.record),
        membership,
        sid: session.sid,
      }),
      sid: session.sid,
    };
  }

  /** 登出：删 Redis 会话（幂等），Cookie 由控制器清除。 */
  async logout(header: string | undefined, sid: string | null): Promise<void> {
    const candidates = new Set<string>();
    if (sid) candidates.add(sid);
    const match = /^Bearer\s+(.+)$/i.exec(header ?? "");
    const token = match?.[1];
    if (token) {
      const fromHeader = this.sessionCredential(token);
      if (fromHeader) candidates.add(fromHeader);
    }
    for (const candidate of candidates) {
      await this.sessions.destroy(candidate);
    }
  }

  /** 会话 Cookie 的有效期（秒），与 Redis TTL 一致。 */
  ttl(): number {
    return this.sessions.ttl;
  }

  async openScope(membership: Membership): Promise<TenantScope> {
    return openKernelScope(this.pool, membership.tenantId);
  }
}
