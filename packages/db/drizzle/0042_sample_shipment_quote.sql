-- 寄样单关联报价单：寄样是报价单上的可选环节（同一批样品 + 客户）。
-- 历史寄样单保持 NULL；删除报价单只解除关联，不删寄样记录。
ALTER TABLE "sample_shipments"
  ADD COLUMN IF NOT EXISTS "quote_id" uuid REFERENCES "quotes" ("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "sample_shipments_quote_idx" ON "sample_shipments" ("quote_id");
