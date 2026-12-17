"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type TripBooking = {
  id: string;
  reference: string;
  version: number;
  trip: { id: string; status: string; version: number } | null;
};

const tripActions = [
  "confirm",
  "prepare",
  "initiate-pickup",
  "confirm-pickup",
  "depart",
  "in-transit",
  "arrive",
  "confirm-delivery",
  "complete",
  "exception",
  "cancel",
] as const;

const tripActionLabels = {
  confirm: "confirm",
  prepare: "prepare",
  "initiate-pickup": "initiatePickup",
  "confirm-pickup": "confirmPickup",
  depart: "depart",
  "in-transit": "inTransit",
  arrive: "arrive",
  "confirm-delivery": "confirmDelivery",
  complete: "complete",
  exception: "exception",
  cancel: "cancel",
} as const satisfies Record<(typeof tripActions)[number], string>;

export function TripProgressForm({ bookings }: { bookings: TripBooking[] }) {
  const t = useTranslations("transport.trip");
  const router = useRouter();
  const [bookingId, setBookingId] = useState(bookings[0]?.id ?? "");
  const [action, setAction] = useState<(typeof tripActions)[number]>("confirm");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const booking = bookings.find((item) => item.id === bookingId);
    if (!booking?.trip) {
      setFailed(true);
      return;
    }
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/transport/bookings/${booking.id}/trip`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: booking.version,
          idempotencyKey: crypto.randomUUID(),
          action,
        }),
      });
      if (!response.ok) setFailed(true);
      else router.refresh();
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
          <Label htmlFor="trip-booking">{t("booking")}</Label>
          <NativeSelect
            id="trip-booking"
            value={bookingId}
            onChange={(event) => setBookingId(event.target.value)}
          >
            {bookings.map((booking) => (
              <NativeSelectOption key={booking.id} value={booking.id}>
                {booking.reference} ({booking.trip?.status ?? t("unassigned")})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="trip-action">{t("action")}</Label>
          <NativeSelect
            id="trip-action"
            value={action}
            onChange={(event) => setAction(event.target.value as (typeof tripActions)[number])}
          >
            {tripActions.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {t(`actions.${tripActionLabels[item]}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("failed")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? t("pending") : t("submit")}
      </Button>
    </form>
  );
}
