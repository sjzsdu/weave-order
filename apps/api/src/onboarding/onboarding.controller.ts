import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Inject,
  Ip,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiErrorResponse, OnboardingClaimInput } from "@weave-order/schema";
import type { OnboardingPreview, OnboardingResult, TeamInvite } from "@weave-order/schema";
import { AuthService } from "../gateway/auth.service";
import { isKernelError } from "../kernel";
import { OnboardingTicketError } from "./ticket";
import { OnboardingService, StartTenantConflict, TeamActionError } from "./onboarding.service";
import { PUBLIC_RATE_LIMIT } from "../http/tokens";
import { PublicRateLimitService } from "../platform/rate-limit";

function fail(status: number, code: string, message: string): HttpException {
  return new HttpException(ApiErrorResponse.parse({ error: { code, message } }), status);
}

function toHttpError(error: unknown): HttpException {
  if (error instanceof HttpException) return error;
  if (error instanceof TeamActionError) {
    const code =
      error.status === 403
        ? "FORBIDDEN"
        : error.status === 404
          ? "NOT_FOUND"
          : error.status === 409
            ? "CONFLICT"
            : "INVALID_INPUT";
    return fail(error.status, code, error.message);
  }
  if (error instanceof StartTenantConflict) {
    return fail(HttpStatus.CONFLICT, "CONFLICT", error.message);
  }
  if (error instanceof OnboardingTicketError) {
    // 410：链接过期或内容已失效，前端据此提示「向对接人要一条新的」。
    // 契约里 error.code 是固定枚举，这里用 INVALID_INPUT + 410 表达「这条链接不再可用」。
    return fail(HttpStatus.GONE, "INVALID_INPUT", error.message);
  }
  if (isKernelError(error)) {
    if (error.code === "PERMISSION_DENIED")
      return fail(HttpStatus.FORBIDDEN, "FORBIDDEN", error.message);
    return fail(HttpStatus.CONFLICT, "CONFLICT", error.message);
  }
  return fail(
    HttpStatus.UNAUTHORIZED,
    "UNAUTHENTICATED",
    error instanceof Error ? error.message : "认证失败",
  );
}

/**
 * 开通链接的领取入口。
 *
 * 与其它业务接口的区别：这里只验令牌、不要求已有 membership——
 * 新老板第一次进来时本来就还没有成员身份。领取成功后，同一账号再访问
 * 业务接口就会正常解析到新租户。
 */
@Controller("api/onboarding")
export class OnboardingController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
    @Inject(PUBLIC_RATE_LIMIT) private readonly limits: PublicRateLimitService,
  ) {}

  @Get("preview")
  async preview(
    @Headers("authorization") authorization?: string,
    @Query("code") code?: string,
  ): Promise<OnboardingPreview> {
    try {
      const claims = await this.auth.verifyClaims(authorization);
      if (!code) throw new OnboardingTicketError("缺少开通链接，请从消息里重新打开");
      return await this.onboarding.preview(code, claims);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  @Post("claim")
  async claim(
    @Headers("authorization") authorization: string | undefined,
    @Body() body: unknown,
  ): Promise<OnboardingResult> {
    try {
      const claims = await this.auth.verifyClaims(authorization);
      const input = OnboardingClaimInput.parse(body);
      return await this.onboarding.claim(input.code, claims);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * 老板自助创建公司：登录即可，不用等平台发链接。
   * 一个账号一间公司；重复调用返回已经建好的那间。
   */
  @Post("start")
  async start(
    @Headers("authorization") authorization: string | undefined,
    @Body() body: unknown,
    @Ip() ip: string | undefined,
    @Headers("x-forwarded-for") forwarded: string | undefined,
  ): Promise<OnboardingResult> {
    try {
      const claims = await this.auth.verifyClaims(authorization);
      const sourceIp = forwarded?.split(",")[0]?.trim() || ip;
      const denial = await this.limits.checkTenantStart(sourceIp, claims.sub);
      if (denial) {
        throw new HttpException(
          ApiErrorResponse.parse({
            error: {
              code: "RATE_LIMITED",
              message: "创建公司请求过于频繁，请稍后再试",
              details: { retryAfterSeconds: denial.retryAfterSeconds },
            },
          }),
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return await this.onboarding.start(claims, body);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** 员工打开邀请链接：先确认是哪家公司、什么角色，再决定接受。 */
  @Get("invite/preview")
  async previewInvite(
    @Headers("authorization") authorization: string | undefined,
    @Query("code") code?: string,
  ) {
    try {
      const claims = await this.auth.verifyClaims(authorization);
      if (!code) throw new TeamActionError("缺少邀请链接，请从消息里重新打开", 400);
      return await this.onboarding.previewInvite(code, claims);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** 接受邀请：登录身份绑定到公司，成为正式成员。 */
  @Post("invite/accept")
  async acceptInvite(
    @Headers("authorization") authorization: string | undefined,
    @Body() body: unknown,
  ): Promise<OnboardingResult> {
    try {
      const claims = await this.auth.verifyClaims(authorization);
      const input = OnboardingClaimInput.parse(body);
      return await this.onboarding.acceptInvite(input.code, claims);
    } catch (error) {
      throw toHttpError(error);
    }
  }
}

/**
 * 团队：邀请同事、看待接受名单。
 *
 * 与开通用的是同一套票据：区别只是 `kind: "invite"`，打开后加入已有公司而不是建新公司。
 */
@Controller("api/team")
export class TeamController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
  ) {}

  @Get("invites")
  async list(@Headers("authorization") authorization?: string) {
    try {
      const { membership } = await this.auth.authenticate(authorization);
      return await this.onboarding.listTeam(membership.tenantId, membership.id);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  @Post("invites")
  async invite(@Headers("authorization") authorization: string | undefined, @Body() body: unknown) {
    try {
      const { claims, membership } = await this.auth.authenticate(authorization);
      return await this.onboarding.invite(
        membership,
        body,
        claims.name ?? claims.email ?? "公司管理员",
      );
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * 调整成员角色 / 数据范围 / 审批额度（设置 → 成员与权限）。
   *
   * 能力与不变量由服务端裁决；前端只决定「是否渲染编辑控件」。
   */
  @Patch("members/:membershipId")
  async updateMember(
    @Headers("authorization") authorization: string | undefined,
    @Param("membershipId") membershipId: string,
    @Body() body: unknown,
  ): Promise<TeamInvite> {
    try {
      const { membership } = await this.auth.authenticate(authorization);
      return await this.onboarding.updateMember(membership, membershipId, body);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * 停用 / 恢复成员（设置 → 成员与权限）。
   *
   * 停用立即失去访问、保留历史；最后一位老板不能被停用，也不能停用自己。
   */
  @Patch("members/:membershipId/status")
  async setMemberStatus(
    @Headers("authorization") authorization: string | undefined,
    @Param("membershipId") membershipId: string,
    @Body() body: unknown,
  ): Promise<TeamInvite> {
    try {
      const { membership } = await this.auth.authenticate(authorization);
      return await this.onboarding.setMemberStatus(membership, membershipId, body);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * 撤销一条待接受的邀请。
   *
   * 只删 INVITED 成员；ACTIVE 成员走「停用」，这里明确拒绝而不是静默删除。
   * 权限由服务端按能力表判定，前端是否显示按钮不影响结果。
   */
  @Delete("invites/:membershipId")
  async revoke(
    @Headers("authorization") authorization: string | undefined,
    @Param("membershipId") membershipId: string,
  ): Promise<{ ok: true }> {
    try {
      const { claims, membership } = await this.auth.authenticate(authorization);
      await this.onboarding.revokeInvite(
        membership,
        membershipId,
        claims.name ?? claims.email ?? "公司管理员",
      );
      return { ok: true };
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
