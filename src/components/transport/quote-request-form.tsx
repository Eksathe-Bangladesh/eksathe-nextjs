"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type BookingOption = { id: string; reference: string };

async function postQuoteRequest(body: unknown): Promise<boolean> {
  const response = await fetch("/api/transport/quotes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}

export function QuoteRequestForm({ bookings }: { bookings: BookingOption[] }) {
  const t = useTranslations("transport");
  const router = useRouter();
  const [bookingId, setBookingId] = useState(bookings[0]?.id ?? "");
  const [goodsCategory, setGoodsCategory] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  if (bookings.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("request.none")}</p>;
  }

  const selectedBookingId = bookings.some((booking) => booking.id === bookingId)
    ? bookingId
    : (bookings[0]?.id ?? "");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    try {
      const ok = await postQuoteRequest({
        bookingId: selectedBookingId,
        goodsCategory: goodsCategory.trim(),
        idempotencyKey: crypto.randomUUID(),
      });
      if (ok) {
        setGoodsCategory("");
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
      <div className="flex flex-col gap-2">
        <Label htmlFor="quote-booking">{t("booking")}</Label>
        <NativeSelect
          id="quote-booking"
          value={selectedBookingId}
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
        <Label htmlFor="quote-goods-category">{t("request.goodsCategory")}</Label>
        <Input
          id="quote-goods-category"
          value={goodsCategory}
          onChange={(event) => setGoodsCategory(event.target.value)}
          placeholder={t("request.goodsCategoryPlaceholder")}
          maxLength={128}
          pattern="[A-Za-z0-9][A-Za-z0-9_.:-]*"
          required
        />
      </div>
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("request.failed")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? t("request.pending") : t("request.submit")}
      </Button>
    </form>
  );
}
