"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { uploadPrivateFile } from "@/lib/client-upload";

type EvidenceRow = {
  id: string;
  kind: string;
  status: string;
  ownershipReference: string;
  createdAt: string;
};
type TrackingRow = {
  id: string;
  sequence: number;
  status: string;
  eventAt: string;
};

export function DeliveryEvidenceWorkspace({
  bookingId,
  tripId,
  tripVersion = 1,
  audience,
  initialEvidence,
  initialTracking,
}: {
  bookingId: string;
  tripId: string;
  tripVersion?: number;
  audience: "customer" | "provider" | "driver" | "operations";
  initialEvidence?: EvidenceRow[];
  initialTracking?: TrackingRow[];
}) {
  const t = useTranslations("transport");
  const [loading, setLoading] = useState(!(initialEvidence || initialTracking));
  const [error, setError] = useState(false);
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false);
  const [evidence, setEvidence] = useState<EvidenceRow[]>(initialEvidence ?? []);
  const [tracking, setTracking] = useState<TrackingRow[]>(initialTracking ?? []);
  const [kind, setKind] = useState<"SIGNATURE" | "PHOTO" | "OTP" | "CONFIRMATION">("PHOTO");
  const [currentTripVersion, setCurrentTripVersion] = useState(tripVersion);
  const [code, setCode] = useState("");
  const [ownershipReference, setOwnershipReference] = useState("");
  const [trackingStatus, setTrackingStatus] = useState("in-transit");

  useEffect(() => {
    let active = true;
    fetch(`/api/transport/bookings/${encodeURIComponent(bookingId)}/tracking`, {
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unavailable");
        return response.json();
      })
      .then((value) => {
        if (!active) return;
        if (value.trip?.id === tripId) {
          setCurrentTripVersion(value.trip.version);
          setTrackingStatus(value.trip.status);
        }
        setEvidence(Array.isArray(value.evidence) ? value.evidence : []);
        setTracking(Array.isArray(value.events) ? value.events : []);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [bookingId, tripId]);

  async function refreshEvidence() {
    const response = await fetch(
      `/api/transport/bookings/${encodeURIComponent(bookingId)}/tracking`,
      { cache: "no-store" },
    );
    if (!response.ok) throw new Error("Unavailable");
    const value = await response.json();
    if (value.trip?.id === tripId) {
      setCurrentTripVersion(value.trip.version);
      setTrackingStatus(value.trip.status);
    }
    setEvidence(value.evidence ?? []);
    setTracking(value.events ?? []);
  }

  async function confirmPickup() {
    const proof = evidence.find((row) => row.kind === "PICKUP" && row.status === "VERIFIED");
    if (!proof) return;
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/pickup/confirm`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            evidenceId: proof.id,
            expectedVersion: currentTripVersion,
            idempotencyKey: crypto.randomUUID(),
            eventAt: new Date().toISOString(),
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      setCurrentTripVersion((v) => v + 1);
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function submitReceiverEvidence(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(false);
    setSuccess(false);
    const form = new FormData(event.currentTarget);
    const file = form.get("evidence-file");
    try {
      let storageKey: string | null = null;
      let contentType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf" | null = null;
      let sizeBytes: number | null = null;
      if (file instanceof File && file.size > 0) {
        const uploaded = await uploadPrivateFile(file, {
          purpose: "transport-evidence",
          bookingId,
          tripId,
          evidenceKind: kind === "SIGNATURE" ? "SIGNATURE" : "PHOTO",
        });
        storageKey = uploaded.key;
        if (
          uploaded.contentType === "image/jpeg" ||
          uploaded.contentType === "image/png" ||
          uploaded.contentType === "image/webp" ||
          uploaded.contentType === "application/pdf"
        )
          contentType = uploaded.contentType;
        sizeBytes = Number(uploaded.sizeBytes);
      }
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/evidence`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            kind,
            storageKey,
            contentType,
            sizeBytes,
            ownershipReference: ownershipReference.trim(),
            idempotencyKey: crypto.randomUUID(),
            eventAt: new Date().toISOString(),
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function verifyOtp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pendingOtp = evidence.find((row) => row.kind === "OTP" && row.status === "PENDING");
    if (!pendingOtp) {
      setError(true);
      return;
    }
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/evidence/otp`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            evidenceId: pendingOtp.id,
            code,
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function submitPickupEvidence(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(false);
    setSuccess(false);
    const form = new FormData(event.currentTarget);
    const file = form.get("pickup-evidence-file");
    if (!(file instanceof File) || file.size === 0) {
      setError(true);
      setPending(false);
      return;
    }
    try {
      const uploaded = await uploadPrivateFile(file, {
        purpose: "transport-evidence",
        bookingId,
        tripId,
        evidenceKind: "PICKUP",
      });
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/pickup`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            storageKey: uploaded.key,
            contentType: uploaded.contentType,
            sizeBytes: Number(uploaded.sizeBytes),
            ownershipReference: `pickup-${tripId}`,
            idempotencyKey: crypto.randomUUID(),
            eventAt: new Date().toISOString(),
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function confirmDelivery() {
    const verified = evidence.find(
      (row) =>
        ["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"].includes(row.kind) &&
        row.status === "VERIFIED",
    );
    if (!verified) {
      setError(true);
      return;
    }
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/delivery`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            evidenceId: verified.id,
            expectedVersion: currentTripVersion,
            idempotencyKey: crypto.randomUUID(),
            eventAt: new Date().toISOString(),
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  async function recordTracking(status: string) {
    setPending(true);
    setError(false);
    setSuccess(false);
    try {
      const response = await fetch(
        `/api/transport/bookings/${encodeURIComponent(bookingId)}/tracking`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tripId,
            status,
            eventAt: new Date().toISOString(),
            expectedVersion: currentTripVersion,
            idempotencyKey: crypto.randomUUID(),
            visibility: audience === "customer" ? "customer" : "provider",
          }),
        },
      );
      if (!response.ok) throw new Error("Unavailable");
      await refreshEvidence();
      setSuccess(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  if (loading)
    return (
      <p className="text-muted-foreground text-sm" aria-busy="true">
        {t("delivery.loading")}
      </p>
    );

  return (
    <div className="space-y-5">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {t("delivery.error")}
        </p>
      ) : null}
      {success ? (
        <p role="status" className="text-sm text-emerald-700">
          {t("delivery.success")}
        </p>
      ) : null}

      <section>
        <h3 className="font-semibold">{t("delivery.timeline")}</h3>
        {tracking.length ? (
          <ol className="mt-3 space-y-2">
            {tracking.map((event) => (
              <li
                key={event.id}
                className="flex items-center justify-between rounded-lg border p-3 text-sm"
              >
                <span>{event.status}</span>
                <Badge variant="outline">{new Date(event.eventAt).toLocaleString()}</Badge>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted-foreground mt-2 text-sm">{t("delivery.noEvents")}</p>
        )}
      </section>

      {audience === "customer" ? (
        <section className="border-t pt-4">
          <h3 className="font-semibold">{t("delivery.receiverConfirmation")}</h3>
          <p className="text-muted-foreground text-sm">{t("delivery.otpUnavailable")}</p>
          <form className="mt-3 grid gap-3 md:grid-cols-2" onSubmit={submitReceiverEvidence}>
            <div className="flex flex-col gap-2">
              <Label htmlFor="receiver-evidence-kind">{t("delivery.method")}</Label>
              <NativeSelect
                id="receiver-evidence-kind"
                value={kind}
                onChange={(event) =>
                  setKind(event.target.value as "SIGNATURE" | "PHOTO" | "OTP" | "CONFIRMATION")
                }
              >
                <NativeSelectOption value="OTP" disabled>
                  {t("delivery.otp")}
                </NativeSelectOption>
                <NativeSelectOption value="SIGNATURE">{t("delivery.signature")}</NativeSelectOption>
                <NativeSelectOption value="PHOTO">{t("delivery.photo")}</NativeSelectOption>
                <NativeSelectOption value="CONFIRMATION">
                  {t("delivery.confirmation")}
                </NativeSelectOption>
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="ownership-reference">{t("delivery.ownershipReference")}</Label>
              <Input
                id="ownership-reference"
                value={ownershipReference}
                onChange={(event) => setOwnershipReference(event.target.value)}
                required
              />
            </div>
            {kind === "SIGNATURE" || kind === "PHOTO" ? (
              <div className="flex flex-col gap-2 md:col-span-2">
                <Label htmlFor="receiver-evidence-file">{t("delivery.evidenceFile")}</Label>
                <Input id="receiver-evidence-file" name="evidence-file" type="file" required />
              </div>
            ) : null}
            <Button type="submit" disabled={pending || !ownershipReference.trim()}>
              {t("delivery.submitEvidence")}
            </Button>
          </form>
          {evidence.some((row) => row.kind === "OTP" && row.status === "PENDING") ? (
            <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={verifyOtp}>
              <div className="flex flex-col gap-2">
                <Label htmlFor="receiver-otp">{t("delivery.otpCode")}</Label>
                <Input
                  id="receiver-otp"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  inputMode="numeric"
                  pattern="[0-9]{6,10}"
                  required
                />
              </div>
              <Button type="submit" disabled={pending || code.length < 6}>
                {t("delivery.verifyOtp")}
              </Button>
            </form>
          ) : null}
          {evidence.some(
            (row) =>
              ["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"].includes(row.kind) &&
              row.status === "VERIFIED",
          ) ? (
            <Button type="button" className="mt-4" disabled={pending} onClick={confirmDelivery}>
              {t("delivery.confirmDelivery")}
            </Button>
          ) : null}
        </section>
      ) : null}

      {audience === "driver" || audience === "provider" || audience === "operations" ? (
        <section className="border-t pt-4">
          {audience === "driver" ? (
            <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={submitPickupEvidence}>
              <div className="flex flex-col gap-2">
                <Label htmlFor="pickup-evidence-file">{t("delivery.pickupEvidence")}</Label>
                <Input id="pickup-evidence-file" name="pickup-evidence-file" type="file" required />
              </div>
              <Button type="submit" disabled={pending}>
                {t("delivery.submitPickupEvidence")}
              </Button>
            </form>
          ) : null}
          {audience === "driver" &&
          evidence.some((row) => row.kind === "PICKUP" && row.status === "VERIFIED") ? (
            <Button type="button" disabled={pending} onClick={confirmPickup}>
              {t("delivery.confirmPickup")}
            </Button>
          ) : null}
          <h3 className="font-semibold">{t("delivery.tripProgress")}</h3>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="flex min-w-52 flex-col gap-2">
              <Label htmlFor="tracking-status">{t("delivery.trackingStatus")}</Label>
              <NativeSelect
                id="tracking-status"
                value={trackingStatus}
                onChange={(event) => setTrackingStatus(event.target.value)}
              >
                {[
                  "pickup-confirmed",
                  "in-transit",
                  "arrived",
                  "receiver-confirmation-pending",
                  "delivery-completed",
                  "delivery-failed",
                  "delivery-exception",
                ].map((status) => (
                  <NativeSelectOption key={status} value={status}>
                    {status}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Button type="button" disabled={pending} onClick={() => recordTracking(trackingStatus)}>
              {t("delivery.recordStatus")}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
