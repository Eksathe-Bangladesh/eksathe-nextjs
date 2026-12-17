"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

async function reviewQuote(quoteId: string, body: unknown): Promise<boolean> {
  const response = await fetch(`/api/transport/quotes/${quoteId}/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}

export function QuoteReviewForm({
  quoteId,
  expectedVersion,
}: {
  quoteId: string;
  expectedVersion: number;
}) {
  const t = useTranslations("transport");
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reasonRequired, setReasonRequired] = useState(false);

  async function submit(decision: "APPROVE" | "REJECT") {
    const trimmed = reason.trim();
    if (decision === "REJECT" && !trimmed) {
      setReasonRequired(true);
      return;
    }
    setReasonRequired(false);
    setPending(true);
    setFailed(false);
    try {
      const ok = await reviewQuote(quoteId, {
        decision,
        expectedVersion,
        idempotencyKey: crypto.randomUUID(),
        reason: trimmed ? trimmed : null,
      });
      if (ok) {
        setReason("");
        router.refresh();
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`review-reason-${quoteId}`}>{t("review.reason")}</Label>
        <Input
          id={`review-reason-${quoteId}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={t("review.reasonPlaceholder")}
          maxLength={1000}
        />
      </div>
      {reasonRequired ? (
        <p role="alert" className="text-destructive text-sm">
          {t("review.reasonRequired")}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("review.failed")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending} onClick={() => submit("APPROVE")}>
          {pending ? t("review.pending") : t("review.approve")}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={pending}
          onClick={() => submit("REJECT")}
        >
          {pending ? t("review.pending") : t("review.reject")}
        </Button>
      </div>
    </div>
  );
}
