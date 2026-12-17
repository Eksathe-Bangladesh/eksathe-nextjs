"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { createTransportFinanceEngine } from "@/lib/application/transport-finance-engine";

type Engine = ReturnType<typeof createTransportFinanceEngine>;
export type TransportFinanceWorkspaceData = Extract<
  Awaited<ReturnType<Engine["workspace"]>>,
  { ok: true }
>;
export type TransportBookingFinanceData = Extract<
  Awaited<ReturnType<Engine["booking"]>>,
  { ok: true }
>;

export function TransportFinanceWorkspace({
  initialWorkspace,
  initialBooking,
}: {
  initialWorkspace?: TransportFinanceWorkspaceData;
  initialBooking?: TransportBookingFinanceData;
} = {}) {
  const t = useTranslations("transport.payments"),
    formatter = useFormatter();
  const [workspace, setWorkspace] = useState(initialWorkspace ?? null),
    [booking, setBooking] = useState(initialBooking ?? null);
  const [bookingId, setBookingId] = useState(initialBooking?.bookingId ?? "");
  const [error, setError] = useState(false),
    [pending, setPending] = useState(false),
    [success, setSuccess] = useState(false);
  const [method, setMethod] = useState(""),
    [checkout, setCheckout] = useState<string | null>(null);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const bdt = (amount: string) =>
    formatter.number(Number(amount), {
      style: "currency",
      currency: "BDT",
      currencyDisplay: "code",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  async function readWorkspace() {
    const response = await fetch("/api/transport/finance", { cache: "no-store" });
    if (!response.ok) throw new Error("Unavailable");
    setWorkspace((await response.json()) as TransportFinanceWorkspaceData);
  }
  async function readBooking(id: string) {
    const response = await fetch(`/api/transport/bookings/${encodeURIComponent(id)}/finance`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Unavailable");
    setBooking((await response.json()) as TransportBookingFinanceData);
  }
  useEffect(() => {
    let active = true;
    fetch("/api/transport/finance", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unavailable");
        const value = (await response.json()) as TransportFinanceWorkspaceData;
        if (active) setWorkspace(value);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!bookingId) return;
    let active = true;
    fetch(`/api/transport/bookings/${encodeURIComponent(bookingId)}/finance`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unavailable");
        const value = (await response.json()) as TransportBookingFinanceData;
        if (active) setBooking(value);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [bookingId]);
  async function mutate(path: string, body: Record<string, unknown>) {
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, idempotencyKey: crypto.randomUUID() }),
      });
      if (!response.ok) throw new Error("Unavailable");
      const result = await response.json();
      if (result.checkoutUrl) setCheckout(result.checkoutUrl as string);
      await readWorkspace();
      if (bookingId) await readBooking(bookingId);
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  const field = (form: HTMLFormElement, name: string) => {
    const v = new FormData(form).get(name);
    return typeof v === "string" ? v : "";
  };
  const financial = workspace?.audience === "finance",
    monitor = financial || workspace?.audience === "operations";
  const payment = booking?.payment;
  const selected = workspace?.collections.filter((c) => selectedCollections.includes(c.id)) ?? [];
  const chosenMethod = method || booking?.methods.find((m) => m.available)?.code || "";
  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground mt-2">{t("description")}</p>
      </header>
      {error ? (
        <p role="alert" className="text-destructive">
          {t("error")}
        </p>
      ) : null}
      {success ? <p role="status">{t("saved")}</p> : null}
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => {
          setError(false);
          void readWorkspace().catch(() => setError(true));
        }}
      >
        {t("reload")}
      </Button>
      {!workspace && !error ? (
        <p className="text-muted-foreground text-sm" aria-busy="true">
          {t("loading")}
        </p>
      ) : null}
      {workspace ? (
        <>
          {workspace.earnings ? (
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: t("collected"), value: workspace.earnings.collected.amount },
                { label: t("completedRevenue"), value: workspace.earnings.completedRevenue.amount },
                { label: t("commission"), value: workspace.earnings.commission.amount },
                { label: t("payable"), value: workspace.earnings.payable.amount },
                { label: t("includedCharges"), value: workspace.earnings.includedCharges.amount },
                { label: t("settled"), value: workspace.earnings.settled.amount },
                { label: t("pending"), value: workspace.earnings.pending.amount },
                { label: t("refunds"), value: workspace.earnings.refunds.amount },
                {
                  label: t("commissionReversed"),
                  value: workspace.earnings.commissionReversed.amount,
                },
              ].map((item) => (
                <div key={item.label} className="rounded-lg border p-4">
                  <dt className="text-muted-foreground text-sm">{item.label}</dt>
                  <dd className="mt-1 font-semibold tabular-nums">{bdt(item.value)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="grid gap-2">
            <Label htmlFor="finance-booking">{t("booking")}</Label>
            <NativeSelect
              id="finance-booking"
              value={bookingId}
              onChange={(event) => {
                setBookingId(event.target.value);
                setBooking(null);
                setError(false);
                setMethod("");
                setCheckout(null);
                setSuccess(false);
              }}
            >
              <NativeSelectOption value="">{t("chooseBooking")}</NativeSelectOption>
              {workspace.bookings.map((b) => (
                <NativeSelectOption key={b.id} value={b.id}>
                  {b.reference}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {booking ? (
            <section className="space-y-4 rounded-xl border p-4">
              <h2 className="font-semibold">
                {t("acceptedAmount")}: {bdt(booking.acceptedSnapshot.total.amount)}
              </h2>
              <ul className="space-y-1 text-sm">
                {booking.acceptedSnapshot.lines.map((line) => (
                  <li key={line.code} className="flex justify-between gap-4">
                    <span>{line.code}</span>
                    <span>{bdt(line.amount.amount)}</span>
                  </li>
                ))}
              </ul>
              <p>
                {t("paymentStatus")}: {payment?.status ?? t("notInitiated")}
              </p>
              {payment?.transactionId ? (
                <p className="wrap-break-word">
                  {t("transactionReference")}: {payment.transactionId}
                </p>
              ) : null}
              {booking.permissions.pay && !payment ? (
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void mutate("/api/transport/payments", { bookingId, methodCode: chosenMethod });
                  }}
                >
                  <div className="grid gap-2">
                    <Label htmlFor="payment-method">{t("method")}</Label>
                    <NativeSelect
                      id="payment-method"
                      value={chosenMethod}
                      onChange={(event) => setMethod(event.target.value)}
                    >
                      <NativeSelectOption value="">{t("chooseMethod")}</NativeSelectOption>
                      {booking.methods.map((m) => (
                        <NativeSelectOption key={m.code} value={m.code} disabled={!m.available}>
                          {m.code}
                          {m.available ? "" : ` — ${t("unavailable")}`}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <Button
                    disabled={
                      pending ||
                      !booking.methods.some((m) => m.code === chosenMethod && m.available)
                    }
                  >
                    {t("initiate")}
                  </Button>
                </form>
              ) : null}
              {checkout ? (
                <a href={checkout} className="text-primary underline" rel="noopener noreferrer">
                  {t("checkout")}
                </a>
              ) : null}
              {payment?.status === "PENDING" && booking.permissions.verify ? (
                <div className="flex flex-wrap gap-3">
                  <Button
                    disabled={pending}
                    onClick={() =>
                      void mutate(`/api/transport/payments/${payment.id}/verify`, {
                        expectedVersion: payment.version,
                      })
                    }
                  >
                    {t("verify")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void mutate(`/api/transport/payments/${payment.id}/cancel`, {
                        expectedVersion: payment.version,
                        reason: t("cancelReason"),
                      })
                    }
                  >
                    {t("cancel")}
                  </Button>
                </div>
              ) : null}
              {monitor ? (
                <div>
                  <h3 className="font-medium">{t("audit")}</h3>
                  <ol className="space-y-1 text-sm">
                    {booking.financialAudit.map((row) => (
                      <li key={row.id}>
                        {row.kind} · {row.sequence} · {row.actorId} ·{" "}
                        {String((row.event as { action?: string })?.action ?? "")}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
              <h3 className="font-medium">{t("history")}</h3>
              <ol className="space-y-1 text-sm">
                {booking.paymentHistory.map((event, index) => {
                  const row = event as {
                    action?: string;
                    resultingStatus?: string;
                    recordedAt?: string;
                  };
                  return (
                    <li key={index}>
                      {row.action} · {row.resultingStatus} · {row.recordedAt}
                    </li>
                  );
                })}
              </ol>
              <p>
                {t("codStatus")}: {booking.cod?.status ?? t("notCollected")}
              </p>
              {booking.cod ? (
                <p>
                  {booking.cod.collectionReference} · {bdt(booking.cod.collectedAmount.amount)}
                </p>
              ) : null}
              {booking.permissions.collect && !booking.cod ? (
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void mutate(`/api/transport/bookings/${bookingId}/cod`, {
                      collectionReference: field(event.currentTarget, "reference"),
                    });
                  }}
                >
                  <div className="grid gap-2">
                    <Label htmlFor="cod-reference">{t("collectionReference")}</Label>
                    <Input name="reference" id="cod-reference" required />
                  </div>
                  <Button disabled={pending || !booking.codAvailable}>
                    {t("verifyCollection")}
                  </Button>
                </form>
              ) : null}
              {monitor ? (
                <div className="space-y-3 border-t pt-4">
                  <Button
                    disabled={pending}
                    onClick={() => void mutate("/api/transport/reconciliation", { bookingId })}
                  >
                    {t("reconcile")}
                  </Button>
                  <form
                    className="flex flex-wrap items-end gap-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void mutate("/api/transport/discrepancies", {
                        bookingId,
                        reason: field(event.currentTarget, "reason"),
                      });
                    }}
                  >
                    <div className="grid gap-2">
                      <Label htmlFor="discrepancy-reason">{t("reason")}</Label>
                      <Input name="reason" id="discrepancy-reason" required maxLength={1000} />
                    </div>
                    <Button disabled={pending} variant="outline">
                      {t("report")}
                    </Button>
                  </form>
                </div>
              ) : null}
              {booking.permissions.refund && payment?.status === "CONFIRMED" ? (
                <form
                  className="grid gap-3 border-t pt-4 sm:grid-cols-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void mutate(`/api/transport/payments/${payment.id}/refunds`, {
                      reference: field(event.currentTarget, "reference"),
                      reason: field(event.currentTarget, "reason"),
                    });
                  }}
                >
                  <div className="grid gap-2">
                    <Label htmlFor="refund-reference">{t("refundReference")}</Label>
                    <Input id="refund-reference" name="reference" required />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="refund-reason">{t("reason")}</Label>
                    <Input id="refund-reason" name="reason" required />
                  </div>
                  <Button disabled={pending}>{t("verifyRefund")}</Button>
                </form>
              ) : null}
            </section>
          ) : null}
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("monitoring")}</h2>
            {workspace.payments.length ? (
              <ul className="space-y-2">
                {workspace.payments.map((p) => (
                  <li
                    key={p.id}
                    className="flex flex-wrap justify-between gap-3 rounded-lg border p-3"
                  >
                    <span>
                      {p.bookingId} · {p.status}
                    </span>
                    <span>{bdt(p.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">{t("empty")}</p>
            )}
          </section>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("collections")}</h2>
            <ul className="space-y-2">
              {workspace.collections.map((c) => (
                <li key={c.id} className="rounded-lg border p-3">
                  {financial ? (
                    <Label>
                      <input
                        type="checkbox"
                        checked={selectedCollections.includes(c.id)}
                        disabled={c.status !== "COLLECTED"}
                        onChange={(event) =>
                          setSelectedCollections((values) =>
                            event.target.checked
                              ? [...values, c.id]
                              : values.filter((id) => id !== c.id),
                          )
                        }
                      />{" "}
                      {c.reference}
                    </Label>
                  ) : (
                    <p>{c.reference}</p>
                  )}
                  <p>
                    {c.status} · {bdt(c.collectedAmount)}
                  </p>
                  {c.commission ? (
                    <p>
                      {t("commission")}: {bdt(c.commission)}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            {financial ? (
              <Button
                disabled={
                  pending ||
                  !workspace.settlementAvailable ||
                  !selected.length ||
                  new Set(selected.map((c) => c.providerId)).size !== 1
                }
                onClick={() =>
                  void mutate("/api/transport/settlements", {
                    providerId: selected[0].providerId,
                    collectionIds: selectedCollections,
                  })
                }
              >
                {t("prepareSettlement")}
              </Button>
            ) : null}
          </section>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("settlements")}</h2>
            <ul className="space-y-3">
              {workspace.settlements.map((s) => (
                <li key={s.id} className="space-y-2 rounded-lg border p-4">
                  <p className="font-medium">
                    {s.reference} · {s.status}
                  </p>
                  <p>
                    {bdt(s.amountSettled)} / {bdt(s.amount)}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {s.periodStart} — {s.periodEnd}
                  </p>
                  <ol className="text-sm">
                    {s.history.map((h, index) => (
                      <li key={index}>
                        {h.action} · {h.status} · {h.at}
                      </li>
                    ))}
                  </ol>
                  {financial && s.status === "PREPARED" ? (
                    <form
                      className="flex flex-wrap items-end gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void mutate(`/api/transport/settlements/${s.id}/verify`, {
                          reference: field(event.currentTarget, "reference"),
                          expectedVersion: s.version,
                        });
                      }}
                    >
                      <div className="grid gap-2">
                        <Label htmlFor={`payout-${s.id}`}>{t("payoutReference")}</Label>
                        <Input id={`payout-${s.id}`} name="reference" required />
                      </div>
                      <Button disabled={pending || !workspace.payoutVerificationAvailable}>
                        {t("verifySettlement")}
                      </Button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("discrepancies")}</h2>
            <ul className="space-y-2">
              {workspace.discrepancies.map((d) => (
                <li key={d.id} className="rounded-lg border p-3">
                  <p>
                    {d.bookingId} · {d.status}
                  </p>
                  <p>{d.reason}</p>
                  {financial && d.status === "OPEN" ? (
                    <form
                      className="mt-2 flex flex-wrap items-end gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void mutate(`/api/transport/discrepancies/${d.id}/resolve`, {
                          expectedVersion: d.version,
                          reason: field(event.currentTarget, "reason"),
                        });
                      }}
                    >
                      <div className="grid gap-2">
                        <Label htmlFor={`resolution-${d.id}`}>{t("reason")}</Label>
                        <Input id={`resolution-${d.id}`} name="reason" required />
                      </div>
                      <Button disabled={pending}>{t("resolve")}</Button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
            <h3 className="font-medium">{t("reconciliationHistory")}</h3>
            <ol className="space-y-1 text-sm">
              {workspace.reconciliationHistory.map((r) => (
                <li key={r.id}>
                  {r.bookingId} · {r.status} · {r.createdAt}
                </li>
              ))}
            </ol>
          </section>
        </>
      ) : null}
    </section>
  );
}
