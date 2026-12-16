"use client";

import { useTranslations } from "next-intl";

type Money = { amount: string; currency: "BDT" };

type FinanceSummaryProps = {
  paymentStatus: string;
  codStatus: string;
  acceptedQuote: boolean;
  goodsAmount: Money | null;
  transportFee: Money | null;
  charges: readonly { code: string | null; amount: Money | null }[];
  total: Money | null;
};

function formatBdt(value: Money | null) {
  if (!value) return null;
  return `BDT ${value.amount}`;
}

export function FinanceSummary({
  paymentStatus,
  codStatus,
  acceptedQuote,
  goodsAmount,
  transportFee,
  charges,
  total,
}: FinanceSummaryProps) {
  const t = useTranslations("transport.finance");
  return (
    <section className="rounded-xl border p-4">
      <h2 className="font-semibold">{t("title")}</h2>
      <dl className="mt-3 grid gap-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("acceptedQuote")}</dt>
          <dd>{acceptedQuote ? t("yes") : t("unavailable")}</dd>
        </div>
        {goodsAmount ? (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{t("goodsAmount")}</dt>
            <dd className="font-medium">{formatBdt(goodsAmount)}</dd>
          </div>
        ) : null}
        {transportFee ? (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{t("transportCharge")}</dt>
            <dd className="font-medium">{formatBdt(transportFee)}</dd>
          </div>
        ) : null}
        {charges.map((charge, index) => (
          <div
            key={`${charge.code ?? "charge"}-${index}`}
            className="flex items-center justify-between gap-3"
          >
            <dt className="text-muted-foreground">{charge.code ?? t("charge")}</dt>
            <dd className="font-medium">{formatBdt(charge.amount)}</dd>
          </div>
        ))}
        {total ? (
          <div className="flex items-center justify-between gap-3 border-t pt-2">
            <dt className="font-medium">{t("total")}</dt>
            <dd className="font-semibold">{formatBdt(total)}</dd>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("payment")}</dt>
          <dd>{paymentStatus === "PERSISTENCE_UNAVAILABLE" ? t("unavailable") : paymentStatus}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("codSettlement")}</dt>
          <dd>{codStatus === "PERSISTENCE_UNAVAILABLE" ? t("unavailable") : codStatus}</dd>
        </div>
      </dl>
    </section>
  );
}
