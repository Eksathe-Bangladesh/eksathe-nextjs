"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function amount(value: string) {
  return { amount: value.trim(), currency: "BDT" as const };
}

async function postProviderQuote(quoteId: string, body: unknown): Promise<boolean> {
  const response = await fetch(`/api/transport/quotes/${quoteId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}

export function ProviderQuoteForm({
  quoteId,
  expectedVersion,
  goodsCategory,
  vehicleCategory,
}: {
  quoteId: string;
  expectedVersion: number;
  goodsCategory: string;
  vehicleCategory: string;
}) {
  const t = useTranslations("transport");
  const router = useRouter();
  const [baseFare, setBaseFare] = useState("");
  const [distanceRate, setDistanceRate] = useState("");
  const [weightRate, setWeightRate] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    try {
      const ok = await postProviderQuote(quoteId, {
        expectedVersion,
        idempotencyKey: crypto.randomUUID(),
        proposal: {
          proposals: [
            {
              goodsCategory,
              vehicleCategory,
              baseFare: amount(baseFare),
              distanceRate: amount(distanceRate),
              weightRate: amount(weightRate),
            },
          ],
        },
      });
      if (ok) {
        setBaseFare("");
        setDistanceRate("");
        setWeightRate("");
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
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`base-fare-${quoteId}`}>{t("provider.baseFare")}</Label>
          <Input
            id={`base-fare-${quoteId}`}
            value={baseFare}
            onChange={(event) => setBaseFare(event.target.value)}
            inputMode="decimal"
            pattern="(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?"
            type="text"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`distance-rate-${quoteId}`}>{t("provider.distanceRate")}</Label>
          <Input
            id={`distance-rate-${quoteId}`}
            value={distanceRate}
            onChange={(event) => setDistanceRate(event.target.value)}
            inputMode="decimal"
            pattern="(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?"
            type="text"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`weight-rate-${quoteId}`}>{t("provider.weightRate")}</Label>
          <Input
            id={`weight-rate-${quoteId}`}
            value={weightRate}
            onChange={(event) => setWeightRate(event.target.value)}
            inputMode="decimal"
            pattern="(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?"
            type="text"
            required
          />
        </div>
      </div>
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("provider.failed")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? t("provider.pending") : t("provider.submit")}
      </Button>
    </form>
  );
}
