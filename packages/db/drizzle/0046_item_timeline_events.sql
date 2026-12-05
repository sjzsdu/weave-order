-- 事项时间线与业务员「小织收件箱」的投影账本（C-001 v7）：item_timeline_events。
--
-- 四条索引对应四种读法：
--   item_timeline_events_tenant_event_idx               UNIQUE(tenant_id, event_id) —— 幂等，一条留言一行投影
--   item_timeline_events_tenant_item_created_idx        (tenant_id, item_id, created_at) —— 事项时间线
--   item_timeline_events_tenant_assignee_handled_created_idx
--                                                      (tenant_id, assignee_id, handled_at, created_at) —— 收件箱读模型
--   item_timeline_events_tenant_share_created_idx      (tenant_id, share_id, created_at) —— 按来源链接查看
--
-- created_at 刻意没有 DEFAULT：时间线排序取 QUESTION_ASKED 的事实时间，由 worker 显式写入；
-- 套 defaultNow() 会让批量补投时同一批留言的时间线塌成一格。
--
-- 外键刻意不对称：
--   event_id / share_id / customer_id → RESTRICT —— 留言事实链的一环，不允许被 delete(quotes)
--                                                      的级联静默抹掉；import reset 会在同一事务内
--                                                      先显式删投影行并逐条写 IMPORT_RESET 审计。
--   item_id → SET NULL —— 事项可以删，留言投影退化成「只在收件箱可见」。
CREATE TABLE "item_timeline_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"item_id" uuid,
	"share_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"assignee_id" varchar(128) NOT NULL,
	"line_index" integer,
	"source" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"handled_at" timestamp with time zone,
	"handled_by" varchar(128),
	CONSTRAINT "item_timeline_events_source_check" CHECK ("item_timeline_events"."source" = 'QUOTE_SHARE_QUESTION')
);
--> statement-breakpoint
ALTER TABLE "item_timeline_events" ADD CONSTRAINT "item_timeline_events_event_id_quote_share_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."quote_share_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_timeline_events" ADD CONSTRAINT "item_timeline_events_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_timeline_events" ADD CONSTRAINT "item_timeline_events_share_id_quote_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."quote_shares"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_timeline_events" ADD CONSTRAINT "item_timeline_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_timeline_events_tenant_event_idx" ON "item_timeline_events" USING btree ("tenant_id","event_id");--> statement-breakpoint
CREATE INDEX "item_timeline_events_tenant_item_created_idx" ON "item_timeline_events" USING btree ("tenant_id","item_id","created_at");--> statement-breakpoint
CREATE INDEX "item_timeline_events_tenant_assignee_handled_created_idx" ON "item_timeline_events" USING btree ("tenant_id","assignee_id","handled_at","created_at");--> statement-breakpoint
CREATE INDEX "item_timeline_events_tenant_share_created_idx" ON "item_timeline_events" USING btree ("tenant_id","share_id","created_at");