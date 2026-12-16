"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type BookingOption = { id: string; reference: string; status: string; version: number };
type FleetOption = { id: string; version: number };

export function AssignmentManagementForm({ bookings }: { bookings: BookingOption[] }) {
  const t = useTranslations("transport.assignment");
  const router = useRouter();
  const [vehicles, setVehicles] = useState<FleetOption[]>([]);
  const [drivers, setDrivers] = useState<FleetOption[]>([]);
  const [bookingId, setBookingId] = useState(bookings[0]?.id ?? "");
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [action, setAction] = useState<"reserve" | "release" | "create-trip">("reserve");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    Promise.all([
      fetch("/api/transport/fleet/vehicles", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/transport/fleet/drivers", { cache: "no-store" }).then((r) => r.json()),
    ])
      .then(([vehicleResult, driverResult]) => {
        setVehicles(vehicleResult.ok ? vehicleResult.vehicles : []);
        setDrivers(driverResult.ok ? driverResult.drivers : []);
      })
      .catch(() => {
        setVehicles([]);
        setDrivers([]);
      });
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    const booking = bookings.find((item) => item.id === bookingId);
    if (!booking) {
      setFailed(true);
      setPending(false);
      return;
    }
    try {
      const body: Record<string, unknown> = {
        expectedVersion: booking.version,
        idempotencyKey: crypto.randomUUID(),
        action,
      };
      if (action === "reserve") {
        body.reservation = {
          vehicleId,
          driverId,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        };
      }
      const response = await fetch(`/api/transport/bookings/${booking.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) setFailed(true);
      else router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  if (bookings.length === 0) return <p className="text-muted-foreground text-sm">{t("none")}</p>;

  return (
    <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="assignment-booking">{t("booking")}</Label>
          <NativeSelect
            id="assignment-booking"
            value={bookingId}
            onChange={(event) => setBookingId(event.target.value)}
          >
            {bookings.map((booking) => (
              <NativeSelectOption key={booking.id} value={booking.id}>
                {booking.reference} ({booking.status})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="assignment-action">{t("action")}</Label>
          <NativeSelect
            id="assignment-action"
            value={action}
            onChange={(event) =>
              setAction(event.target.value as "reserve" | "release" | "create-trip")
            }
          >
            <NativeSelectOption value="reserve">{t("reserve")}</NativeSelectOption>
            <NativeSelectOption value="release">{t("release")}</NativeSelectOption>
            <NativeSelectOption value="create-trip">{t("createTrip")}</NativeSelectOption>
          </NativeSelect>
        </div>
      </div>
      {action === "reserve" ? (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="assignment-vehicle">{t("vehicle")}</Label>
            <NativeSelect
              id="assignment-vehicle"
              value={vehicleId}
              onChange={(event) => setVehicleId(event.target.value)}
              required
            >
              <NativeSelectOption value="">-</NativeSelectOption>
              {vehicles.map((vehicle) => (
                <NativeSelectOption key={vehicle.id} value={vehicle.id}>
                  {vehicle.id} · v{vehicle.version}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="assignment-driver">{t("driver")}</Label>
            <NativeSelect
              id="assignment-driver"
              value={driverId}
              onChange={(event) => setDriverId(event.target.value)}
              required
            >
              <NativeSelectOption value="">-</NativeSelectOption>
              {drivers.map((driver) => (
                <NativeSelectOption key={driver.id} value={driver.id}>
                  {driver.id} · v{driver.version}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </div>
      ) : null}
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
