-- 样品分档价：按起订量维护单价，报价时作为默认单价（仍可人工覆盖）。
-- 存 jsonb 而不是拆表：一份样品最多十来档、只随样品整体读写，
-- 当前也没有「按价格区间检索样品」的需求。
ALTER TABLE "samples" ADD COLUMN IF NOT EXISTS "price_tiers" jsonb;
