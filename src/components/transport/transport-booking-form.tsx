"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type TransportListing = {
  id: string;
  category: string;
  district: string;
  kind: string;
  vehicleDetails: { vehicleClass: string; passengerCapacity: number | null } | null;
};

export function TransportBookingForm({ listings }: { listings: TransportListing[] }) {
  const t = useTranslations("transport.bookingCreate");
  const router = useRouter();
  const [listingId, setListingId] = useState(listings[0]?.id ?? "");
  const [vehicleClass, setVehicleClass] = useState(listings[0]?.vehicleDetails?.vehicleClass ?? "");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [success, setSuccess] = useState(false);

  function formText(form: FormData, name: string) {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    setSuccess(false);

    const form = new FormData(event.currentTarget);
    const passengersValue = formText(form, "passengers");
    const weightValue = formText(form, "weightKg");
    const volumeValue = formText(form, "volumeM3");
    const windowStart = new Date(formText(form, "windowStart")).toISOString();
    const windowEnd = new Date(formText(form, "windowEnd")).toISOString();
    const submittedVehicleClass = formText(form, "vehicleClass") || vehicleClass;

    try {
      const response = await fetch("/api/transport/bookings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          listingId,
          requestId: null,
          pickup: formText(form, "pickup"),
          destination: formText(form, "destination"),
          windowStart,
          windowEnd,
          cargoDescription: formText(form, "cargoDescription") || null,
          weightKg: weightValue || null,
          volumeM3: volumeValue || null,
          passengers: passengersValue ? Number(passengersValue) : null,
          vehicleClass: submittedVehicleClass,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      if (!response.ok) {
        setFailed(true);
        return;
      }
      setSuccess(true);
      event.currentTarget.reset();
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  if (listings.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("none")}</p>;
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-listing">{t("listing")}</Label>
          <NativeSelect
            id="transport-listing"
            value={listingId}
            onChange={(event) => {
              const nextListingId = event.target.value;
              setListingId(nextListingId);
              setVehicleClass(
                listings.find((listing) => listing.id === nextListingId)?.vehicleDetails
                  ?.vehicleClass ?? "",
              );
            }}
            required
          >
            {listings.map((listing) => (
              <NativeSelectOption key={listing.id} value={listing.id}>
                {listing.category} · {listing.district} · {listing.kind}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-vehicle-class">{t("vehicleClass")}</Label>
          <Input
            id="transport-vehicle-class"
            name="vehicleClass"
            value={vehicleClass}
            onChange={(event) => setVehicleClass(event.target.value)}
            maxLength={64}
            required
          />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-pickup">{t("pickup")}</Label>
          <Input id="transport-pickup" name="pickup" required maxLength={1000} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-destination">{t("destination")}</Label>
          <Input id="transport-destination" name="destination" required maxLength={1000} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-window-start">{t("windowStart")}</Label>
          <Input id="transport-window-start" name="windowStart" type="datetime-local" required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-window-end">{t("windowEnd")}</Label>
          <Input id="transport-window-end" name="windowEnd" type="datetime-local" required />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-passengers">{t("passengers")}</Label>
          <Input id="transport-passengers" name="passengers" type="number" min="1" step="1" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-weight">{t("weightKg")}</Label>
          <Input id="transport-weight" name="weightKg" inputMode="decimal" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-volume">{t("volumeM3")}</Label>
          <Input id="transport-volume" name="volumeM3" inputMode="decimal" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="transport-cargo">{t("cargoDescription")}</Label>
          <Input id="transport-cargo" name="cargoDescription" maxLength={1000} />
        </div>
      </div>

      {failed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("failed")}
        </p>
      ) : null}
      {success ? (
        <p role="status" className="text-sm text-emerald-700">
          {t("success")}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? t("pending") : t("submit")}
        </Button>
      </div>
    </form>
  );
}
