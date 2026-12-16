"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

export function FleetRegistrationForm() {
  const t = useTranslations("transport.fleet");
  const router = useRouter();
  const [kind, setKind] = useState<"vehicle" | "driver">("vehicle");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  function formText(form: FormData, name: string) {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    const form = new FormData(event.currentTarget);
    const idempotencyKey = crypto.randomUUID();

    const body =
      kind === "vehicle"
        ? {
            registrationNumber: formText(form, "registrationNumber"),
            vehicleClass: formText(form, "vehicleClass"),
            passengerCapacity: Number(formText(form, "passengerCapacity") || 0) || null,
            cargoCapacityKg: formText(form, "cargoCapacityKg") || null,
            available: true,
            maintenanceRestricted: false,
            operationallyRestricted: false,
            availabilityWindows: [],
            blockedWindows: [],
            maintenanceWindows: [],
            internalNotes: null,
            idempotencyKey,
          }
        : {
            license: {
              number: formText(form, "licenseNumber"),
              issuer: formText(form, "licenseIssuer"),
              validFrom: new Date(formText(form, "licenseValidFrom")).toISOString(),
              expiresAt: new Date(formText(form, "licenseExpiresAt")).toISOString(),
            },
            eligibleVehicleClasses: [formText(form, "eligibleVehicleClass")],
            available: true,
            operationallyRestricted: false,
            availabilityWindows: [],
            blockedWindows: [],
            internalNotes: null,
            idempotencyKey,
          };

    try {
      const response = await fetch(
        kind === "vehicle" ? "/api/transport/fleet/vehicles" : "/api/transport/fleet/drivers",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) {
        setFailed(true);
        return;
      }
      event.currentTarget.reset();
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
      <div className="flex flex-col gap-2">
        <Label htmlFor="fleet-kind">{t("kind")}</Label>
        <NativeSelect
          id="fleet-kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as "vehicle" | "driver")}
        >
          <NativeSelectOption value="vehicle">{t("vehicle")}</NativeSelectOption>
          <NativeSelectOption value="driver">{t("driver")}</NativeSelectOption>
        </NativeSelect>
      </div>
      {kind === "vehicle" ? (
        <>
          <div className="flex flex-col gap-2">
            <Label htmlFor="registration-number">{t("registrationNumber")}</Label>
            <Input id="registration-number" name="registrationNumber" required maxLength={64} />
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="vehicle-class">{t("vehicleClass")}</Label>
              <Input id="vehicle-class" name="vehicleClass" required maxLength={64} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="passenger-capacity">{t("passengerCapacity")}</Label>
              <Input
                id="passenger-capacity"
                name="passengerCapacity"
                type="number"
                min="1"
                step="1"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="cargo-capacity">{t("cargoCapacity")}</Label>
              <Input id="cargo-capacity" name="cargoCapacityKg" inputMode="decimal" />
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="license-number">{t("licenseNumber")}</Label>
              <Input id="license-number" name="licenseNumber" required maxLength={64} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="license-issuer">{t("licenseIssuer")}</Label>
              <Input id="license-issuer" name="licenseIssuer" required maxLength={64} />
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="license-valid-from">{t("licenseValidFrom")}</Label>
              <Input
                id="license-valid-from"
                name="licenseValidFrom"
                type="datetime-local"
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="license-expires-at">{t("licenseExpiresAt")}</Label>
              <Input
                id="license-expires-at"
                name="licenseExpiresAt"
                type="datetime-local"
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="eligible-vehicle-class">{t("eligibleVehicleClass")}</Label>
              <Input
                id="eligible-vehicle-class"
                name="eligibleVehicleClass"
                required
                maxLength={64}
              />
            </div>
          </div>
        </>
      )}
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
