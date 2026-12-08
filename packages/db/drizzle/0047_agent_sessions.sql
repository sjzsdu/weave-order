CREATE TYPE "public"."agent_confirmation_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."agent_message_role" AS ENUM('user', 'assistant', 'tool', 'system');--> statement-breakpoint
CREATE TYPE "public"."agent_message_status" AS ENUM('SENDING', 'SENT', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."agent_session_status" AS ENUM('ACTIVE', 'ARCHIVED');--> statement-breakpoint
CREATE TYPE "public"."agent_tool_call_status" AS ENUM('RUNNING', 'SUCCEEDED', 'FAILED', 'NEEDS_CONFIRMATION', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."agent_tool_write_level" AS ENUM('READ', 'DRAFT', 'ACTION', 'TERMINAL');--> statement-breakpoint
CREATE TABLE "agent_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"tool_call_id" uuid NOT NULL,
	"action" varchar(128) NOT NULL,
	"target_type" varchar(32) NOT NULL,
	"target_id" uuid,
	"payload" jsonb,
	"required_capability" varchar(64) NOT NULL,
	"requested_by" varchar(128) NOT NULL,
	"assignee_id" varchar(128) NOT NULL,
	"status" "agent_confirmation_status" DEFAULT 'PENDING' NOT NULL,
	"decided_by" varchar(128),
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"idempotency_key" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"client_request_id" varchar(128) NOT NULL,
	"role" "agent_message_role" NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"attachment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"intent_id" uuid,
	"status" "agent_message_status" DEFAULT 'SENT' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" varchar(80) NOT NULL,
	"status" "agent_session_status" DEFAULT 'ACTIVE' NOT NULL,
	"context" jsonb,
	"created_by" varchar(128) NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"credits_used" integer DEFAULT 0 NOT NULL,
	"retention_until" timestamp with time zone DEFAULT now() + interval '180 days' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_tool_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"message_id" uuid,
	"tool_key" varchar(128) NOT NULL,
	"write_level" "agent_tool_write_level" NOT NULL,
	"input" jsonb,
	"output_summary" jsonb,
	"status" "agent_tool_call_status" DEFAULT 'RUNNING' NOT NULL,
	"error_code" varchar(64),
	"duration_ms" integer,
	"draft_ref" jsonb,
	"confirmation_id" uuid,
	"idempotency_key" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_confirmations_tool_call_idx" ON "agent_confirmations" USING btree ("tenant_id","tool_call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_confirmations_idempotency_idx" ON "agent_confirmations" USING btree ("tenant_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "agent_confirmations_assignee_idx" ON "agent_confirmations" USING btree ("tenant_id","assignee_id","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_messages_client_request_idx" ON "agent_messages" USING btree ("tenant_id","session_id","client_request_id");--> statement-breakpoint
CREATE INDEX "agent_messages_session_created_idx" ON "agent_messages" USING btree ("tenant_id","session_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_sessions_owner_activity_idx" ON "agent_sessions" USING btree ("tenant_id","created_by","status","last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tool_calls_idempotency_idx" ON "agent_tool_calls" USING btree ("tenant_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "agent_tool_calls_session_created_idx" ON "agent_tool_calls" USING btree ("tenant_id","session_id","created_at");