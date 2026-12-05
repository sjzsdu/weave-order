CREATE TABLE "receivable_event_keys" (
	"tenant_id" uuid NOT NULL,
	"receivable_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"action" text NOT NULL,
	"target_id" uuid NOT NULL,
	"fingerprint_version" integer NOT NULL,
	"fingerprint_hash" text NOT NULL,
	"receipt_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_event_keys_tenant_id_receivable_id_event_id_idempotency_key_pk" PRIMARY KEY("tenant_id","receivable_id","event_id","idempotency_key"),
	CONSTRAINT "receivable_event_keys_action_check" CHECK ("receivable_event_keys"."action" in ('create', 'record_payment')),
	CONSTRAINT "receivable_event_keys_fingerprint_hash_check" CHECK ("receivable_event_keys"."fingerprint_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "receivable_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receivable_id" uuid NOT NULL,
	"action" text NOT NULL,
	"target_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"canonical" text NOT NULL,
	"fingerprint_version" integer DEFAULT 1 NOT NULL,
	"fingerprint_hash" text NOT NULL,
	"projection_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_events_action_check" CHECK ("receivable_events"."action" in ('create', 'record_payment')),
	CONSTRAINT "receivable_events_fingerprint_hash_check" CHECK ("receivable_events"."fingerprint_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "receivable_events_projection_version_check" CHECK ("receivable_events"."projection_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "receivable_event_keys" ADD CONSTRAINT "receivable_event_keys_receivable_id_receivables_id_fk" FOREIGN KEY ("receivable_id") REFERENCES "public"."receivables"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_event_keys" ADD CONSTRAINT "receivable_event_keys_event_id_receivable_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."receivable_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_events" ADD CONSTRAINT "receivable_events_receivable_id_receivables_id_fk" FOREIGN KEY ("receivable_id") REFERENCES "public"."receivables"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_event_keys_scope_idx" ON "receivable_event_keys" USING btree ("tenant_id","action","target_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "receivable_event_keys_tenant_receivable_idx" ON "receivable_event_keys" USING btree ("tenant_id","receivable_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_events_tenant_receivable_projection_idx" ON "receivable_events" USING btree ("tenant_id","receivable_id","projection_version");--> statement-breakpoint
CREATE INDEX "receivable_events_tenant_target_idx" ON "receivable_events" USING btree ("tenant_id","action","target_id");--> statement-breakpoint
-- 应收事件只追加：UPDATE / DELETE 一律由数据库拒绝。
-- 这是 INV-03「已确认应收不可改，补充用追加事件」的物理防线：即使有人拿到
-- SQL 权限也改不了历史，冲销只能作为新事件追加。
CREATE OR REPLACE FUNCTION weave_receivable_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'receivable_events is append-only: % is not allowed', TG_OP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER weave_receivable_events_no_update
  BEFORE UPDATE ON receivable_events
  FOR EACH ROW EXECUTE FUNCTION weave_receivable_events_append_only();
--> statement-breakpoint
CREATE TRIGGER weave_receivable_events_no_delete
  BEFORE DELETE ON receivable_events
  FOR EACH ROW EXECUTE FUNCTION weave_receivable_events_append_only();
