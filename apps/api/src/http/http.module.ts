import { Module } from "@nestjs/common";
import type { Provider } from "@nestjs/common";
import { PersonalAccessController } from "../auth/auth.controller";
import { GatewayModule } from "../gateway/gateway.module";
import { createKernel } from "../kernel";
import type { Kernel } from "../kernel";
import { PublicShareService } from "../shares/public-share.service";
import { PrintAgentAuthService } from "../kernel/print/agent-auth.service";
import { PrintAgentHub } from "../kernel/print/agent-hub";
import { AppDatabaseProvider, DatabaseProvider } from "../platform/database.provider";
import { DatabaseModule } from "../platform/database.module";
import { OnboardingController, TeamController } from "../onboarding/onboarding.controller";
import { CreditsController } from "./usage.controller";
import { LlmSettingsController } from "./llm-settings.controllers";
import { OnboardingService } from "../onboarding/onboarding.service";
import { PublicRateLimitService } from "../platform/rate-limit";
import { MediaService } from "../media/media.service";
import { createObjectStorageFromEnv } from "../platform/storage";
import { loadEnv } from "../platform/env";
import { QuoteAgentService } from "./quote-agent.service";
import { OpportunityMiningService } from "./opportunity-mining.service";
import {
  ApprovalController,
  AuditController,
  AuditLogController,
  CatalogController,
  ContactsController,
  HealthController,
  ImportController,
  OrderController,
  PanoramaController,
  PricingController,
  QuoteController,
  RevisionController,
  QuoteAgentController,
} from "./controllers";
import { AgentActorService } from "./agent-actor.service";
import { HumanActorService } from "./human-actor.service";
import { PublicQuoteController, QuoteSharesController } from "./shares.controllers";
import { PublicSampleCardController } from "./public-sample.controllers";
import { PublicSampleCardService } from "../kernel/public-sample-card.service";
import { PrintAgentController, PrintController } from "./print.controllers";
import { MediaController } from "./media.controllers";
import { MeasureUnitsController } from "./measure-units.controllers";
import { CodeRulesController } from "./code-rules.controllers";
import { FieldOptionsController } from "./field-options.controllers";
import { InboundController } from "./inbound.controllers";
import { InboundInputController } from "./inbound-input.controllers";
import { InboundExecutorService } from "./inbound-executor.service";
import { IntentController } from "./intents.controllers";
import { IntentExecutorService } from "./intent-executor.service";
import { AgentTurnExecutorService } from "./agent-turn-executor.service";
import { OnboardingStateController } from "./onboarding-state.controller";
import { DemoScenesController } from "../demo/scenes.controller";
import { demoScenesEnabled } from "../demo/scene-catalog";
import { InboundIntakeService } from "./inbound-intake.service";
import { SampleController } from "./samples.controllers";
import { SampleShipmentController } from "./sample-shipments.controllers";
import { ItemController } from "./items.controllers";
import { MessageController } from "./messages.controllers";
import { AgentConfirmationController, AgentSessionController } from "./agent.controllers";
import { AsrController } from "./asr.controllers";
import { ResourceController } from "./resources.controllers";
import { OpportunityController } from "./opportunities.controllers";
import { createAsrGatewayFromEnv } from "../platform/asr";
import {
  AGENT_ACTOR,
  ASR_GATEWAY,
  HUMAN_ACTOR,
  KERNEL,
  MEDIA_SERVICE,
  OPPORTUNITY_MINING,
  PUBLIC_RATE_LIMIT,
  PUBLIC_SAMPLE,
  PUBLIC_SHARE,
  QUOTE_AGENT,
} from "./tokens";

const providers: Provider[] = [
  {
    // 回落内核：仅供本地/演示的无凭据路径与 /api/health 探针使用。
    // 真实租户的每一条请求（HUMAN 与 AGENT 两条面）都由各自的 actor service
    // 通过 `openScope` 打开绑定 tenantId 的会话内核，见 human-actor.service.ts
    // 与 agent-actor.service.ts（铁律 G4）。
    provide: KERNEL,
    useFactory: (database: DatabaseProvider): Kernel => createKernel(database.handle.db),
    inject: [DatabaseProvider],
  },
  HumanActorService,
  {
    provide: HUMAN_ACTOR,
    useExisting: HumanActorService,
  },
  AgentActorService,
  {
    provide: AGENT_ACTOR,
    useExisting: AgentActorService,
  },
  QuoteAgentService,
  OpportunityMiningService,
  IntentExecutorService,
  AgentTurnExecutorService,
  InboundIntakeService,
  InboundExecutorService,
  PrintAgentAuthService,
  PrintAgentHub,
  {
    // 显式工厂：限流器的构造参数是配置（secret / redisUrl），不走 Nest 反射注入。
    provide: PUBLIC_RATE_LIMIT,
    useFactory: (): PublicRateLimitService => new PublicRateLimitService(),
  },
  {
    provide: QUOTE_AGENT,
    useFactory: (service: QuoteAgentService): QuoteAgentService => service,
    inject: [QuoteAgentService],
  },
  {
    provide: OPPORTUNITY_MINING,
    useExisting: OpportunityMiningService,
  },
  {
    provide: PUBLIC_SHARE,
    useFactory: (database: AppDatabaseProvider): PublicShareService =>
      new PublicShareService(database.pool),
    inject: [AppDatabaseProvider],
  },
  {
    provide: PUBLIC_SAMPLE,
    useFactory: (database: AppDatabaseProvider): PublicSampleCardService =>
      new PublicSampleCardService(database.pool),
    inject: [AppDatabaseProvider],
  },
  OnboardingService,
  {
    // 对象存储句柄只在组合根创建；控制器与内核都拿不到它。
    provide: MEDIA_SERVICE,
    useFactory: (): MediaService => new MediaService(createObjectStorageFromEnv(loadEnv())),
  },
  {
    // ASR 网关同样只在组合根创建；未配置时拿到的是显式不可用实现。
    provide: ASR_GATEWAY,
    useFactory: () => createAsrGatewayFromEnv(loadEnv()),
  },
];

@Module({
  imports: [DatabaseModule, GatewayModule],
  controllers: [
    HealthController,
    PersonalAccessController,
    CatalogController,
    ContactsController,
    QuoteController,
    AuditController,
    AuditLogController,
    ApprovalController,
    PanoramaController,
    ImportController,
    PricingController,
    OrderController,
    RevisionController,
    QuoteAgentController,
    PublicQuoteController,
    PublicSampleCardController,
    QuoteSharesController,
    MeasureUnitsController,
    CodeRulesController,
    PrintController,
    PrintAgentController,
    MediaController,
    AsrController,
    FieldOptionsController,
    InboundController,
    InboundInputController,
    IntentController,
    OnboardingStateController,
    SampleController,
    SampleShipmentController,
    ItemController,
    MessageController,
    AgentSessionController,
    AgentConfirmationController,
    ResourceController,
    OpportunityController,
    OnboardingController,
    TeamController,
    CreditsController,
    LlmSettingsController,
    // 剧本接口按部署形态条件注册：生产镜像里不存在这个路由。
    ...(demoScenesEnabled() ? [DemoScenesController] : []),
  ],
  providers,
})
export class HttpModule {}
