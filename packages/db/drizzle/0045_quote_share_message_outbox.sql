-- 客户留言投递载体（C-001 v5）：quote_share_message_outbox。
--
-- 与 0044 分开的原因：部分唯一索引的 WHERE 子句引用了新加入的枚举值，
-- PostgreSQL 不允许在「添加枚举值」的同一个事务里使用它。
--
-- 三条索引对应三种读法：
--   quote_share_message_outbox_tenant_event_idx         UNIQUE(tenant_id, event_id) —— 一条留言一条投递行（幂等）
--   quote_share_message_outbox_tenant_status_next_idx   (tenant_id, status, next_attempt_at) —— worker 领取
--   quote_share_message_outbox_tenant_share_created_idx (tenant_id, share_id, created_at) —— 按链接查看
-- 以及分享事实的单例唯一索引：
--   quote_share_events_singleton_event_idx               UNIQUE(tenant_id, share_id, event)
--                                                      WHERE event IN ('GENERATED','SENT','REVOKED')
--
-- 两个外键都是 RESTRICT：投递行是事实链的一环，不允许被 delete(quotes) 的级联静默抹掉。
-- import reset 会在同一事务内先显式删投递行并逐条写 IMPORT_RESET 审计，再删报价。
CREATE TABLE "quote_share_message_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"assignee_id" varchar(128) NOT NULL,
	"line_index" integer,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" varchar(500),
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_share_message_outbox_status_check" CHECK ("quote_share_message_outbox"."status" in ('PENDING','DELIVERED','DEAD')),
	CONSTRAINT "quote_share_message_outbox_attempts_check" CHECK ("quote_share_message_outbox"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "quote_share_message_outbox" ADD CONSTRAINT "quote_share_message_outbox_event_id_quote_share_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."quote_share_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_share_message_outbox" ADD CONSTRAINT "quote_share_message_outbox_share_id_quote_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."quote_shares"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_share_message_outbox" ADD CONSTRAINT "quote_share_message_outbox_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_share_message_outbox_tenant_event_idx" ON "quote_share_message_outbox" USING btree ("tenant_id","event_id");--> statement-breakpoint
CREATE INDEX "quote_share_message_outbox_tenant_status_next_idx" ON "quote_share_message_outbox" USING btree ("tenant_id","status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "quote_share_message_outbox_tenant_share_created_idx" ON "quote_share_message_outbox" USING btree ("tenant_id","share_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_share_events_singleton_event_idx" ON "quote_share_events" USING btree ("tenant_id","share_id","event") WHERE "quote_share_events"."event" in ('GENERATED','SENT','REVOKED');