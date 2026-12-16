"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";

async function acceptQuote(quoteId: string, body: unknown): Promise<boolean> {
  const response = await fetch(`/api/transport/quotes/${quoteId}/accept`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}

export function QuoteAcceptForm({
  quoteId,
  expectedVersion,
}: {
  quoteId: string;
  expectedVersion: number;
}) {
  const t = useTranslations("transport");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit() {
    setPending(true);
    setFailed(false);
    try {
      const ok = await acceptQuote(quoteId, {
        expectedVersion,
        idempotencyKey: crypto.randomUUID(),
      });
      if (ok) router.refresh();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("accept.failed")}
        </p>
      ) : null}
      <Button type="button" disabled={pending} onClick={submit}>
        {pending ? t("accept.pending") : t("accept.submit")}
      </Button>
    </div>
  );
}
