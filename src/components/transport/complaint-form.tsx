"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type BookingOption = { id: string; reference: string };

const categories = [
  "lost-goods",
  "damaged-goods",
  "missing-goods",
  "quantity-shortage",
  "quantity-excess",
  "incorrect-goods",
  "failed-delivery",
  "pickup-discrepancy",
  "warehouse-discrepancy",
  "transport-incident",
  "custody-incident",
] as const;

const categoryLabels = {
  "lost-goods": "lostGoods",
  "damaged-goods": "damagedGoods",
  "missing-goods": "missingGoods",
  "quantity-shortage": "quantityShortage",
  "quantity-excess": "quantityExcess",
  "incorrect-goods": "incorrectGoods",
  "failed-delivery": "failedDelivery",
  "pickup-discrepancy": "pickupDiscrepancy",
  "warehouse-discrepancy": "warehouseDiscrepancy",
  "transport-incident": "transportIncident",
  "custody-incident": "custodyIncident",
} as const satisfies Record<(typeof categories)[number], string>;

export function ComplaintForm({
  bookings,
  onSubmitted,
}: {
  bookings: BookingOption[];
  onSubmitted?: () => void;
}) {
  const t = useTranslations("transport.complaints");
  const [category, setCategory] = useState<(typeof categories)[number]>("damaged-goods");
  const [bookingId, setBookingId] = useState(bookings[0]?.id ?? "");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [success, setSuccess] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    setUnavailable(false);
    setSuccess(false);
    const form = new FormData(event.currentTarget);
    const descriptionValue = form.get("description");
    const description = typeof descriptionValue === "string" ? descriptionValue.trim() : "";
    try {
      const response = await fetch("/api/transport/complaints", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category,
          description,
          bookingId,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      if (response.status === 503) setUnavailable(true);
      else if (!response.ok) setFailed(true);
      else {
        setSuccess(true);
        event.currentTarget.reset();
        onSubmitted?.();
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  if (bookings.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("none")}</p>;
  }

  return (
    <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="complaint-booking">{t("booking")}</Label>
          <NativeSelect
            id="complaint-booking"
            value={bookingId}
            onChange={(event) => setBookingId(event.target.value)}
            required
          >
            {bookings.map((booking) => (
              <NativeSelectOption key={booking.id} value={booking.id}>
                {booking.reference}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="complaint-category">{t("category")}</Label>
          <NativeSelect
            id="complaint-category"
            value={category}
            onChange={(event) => setCategory(event.target.value as (typeof categories)[number])}
          >
            {categories.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {t(`categories.${categoryLabels[item]}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="complaint-description">{t("description")}</Label>
        <Input
          id="complaint-description"
          name="description"
          required
          minLength={1}
          maxLength={4000}
        />
      </div>
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("failed")}
        </p>
      ) : null}
      {unavailable ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t("unavailable")}
        </p>
      ) : null}
      {success ? (
        <p role="status" className="text-sm text-emerald-700">
          {t("success")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? t("pending") : t("submit")}
      </Button>
    </form>
  );
}
