ALTER TABLE "llm_settings" ADD COLUMN "api_key_ciphertext" varchar(2048);--> statement-breakpoint
ALTER TABLE "llm_settings" ADD COLUMN "api_key_hint" varchar(16);
