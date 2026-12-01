"use client";

import { useParams } from "next/navigation";
import { QuoteWorkbench } from "@/quote-workbench";

export default function QuotePage() {
  const params = useParams<{ quoteId: string }>();
  return <QuoteWorkbench key={params.quoteId} quoteId={params.quoteId} />;
}
