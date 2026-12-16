import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

import { headers } from "next/headers";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { validateStoredObject } from "@/lib/storage/s3";

import { enqueueAndDispatchTransportNotifications } from "./transport-notifications";

const evidenceKindSchema = z.enum(["PICKUP", "OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"]);
const evidencePolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  allowedKinds: z.array(evidenceKindSchema).min(1),
  otp: z
    .strictObject({
      verifier: z.literal("HMAC_SHA256"),
      codeLength: z.number().int().min(6).max(10),
      ttlSeconds: z.number().int().min(60).max(86400),
      maxRetries: z.number().int().min(1).max(20),
    })
    .nullable(),
});
const trackingPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  initialStatus: z.string().min(1).max(128),
  transitions: z.record(z.string(), z.array(z.string())),
});

const submitEvidenceSchema = z.strictObject({
  bookingId: z.string().min(1).max(128),
  tripId: z.string().min(1).max(128),
  kind: z.enum(["PICKUP", "OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"]),
  storageKey: z.string().min(1).max(240).nullable().optional(),
  contentType: z
    .enum(["image/jpeg", "image/png", "image/webp", "application/pdf"])
    .nullable()
    .optional(),
  sizeBytes: z.number().int().positive().max(10_000_000).nullable().optional(),
  ownershipReference: z.string().min(1).max(128),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  eventAt: z.iso.datetime({ offset: true }),
});

const verifyOtpSchema = z.strictObject({
  bookingId: z.string().min(1).max(128),
  tripId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  code: z.string().regex(/^[0-9]{6,10}$/),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

const trackingSchema = z.strictObject({
  bookingId: z.string().min(1).max(128),
  tripId: z.string().min(1).max(128),
  status: z.string().min(1).max(128),
  eventAt: z.iso.datetime({ offset: true }),
  expectedVersion: z.number().int().positive().max(2147483646),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  visibility: z.enum(["public", "customer", "provider", "internal"]),
});

const confirmDeliverySchema = z.strictObject({
  bookingId: z.string().min(1).max(128),
  tripId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive().max(2147483646),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  eventAt: z.iso.datetime({ offset: true }),
});

async function getSetting<T>(
  key: string,
  schema: z.ZodType<T>,
  db: Pick<Prisma.TransactionClient, "platformSetting"> = prisma,
) {
  const row = await db.platformSetting.findUnique({ where: { key } });
  if (!row) return null;
  const parsed = schema.safeParse(row.value);
  return parsed.success ? parsed.data : null;
}

async function getActor() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.status !== "active") return null;
  return user;
}

function otpHash(code: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("OTP verifier not configured");
  return createHmac("sha256", secret).update(code).digest("hex");
}

function secureEqual(left: string, right: string) {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function loadBookingTrip(
  bookingId: string,
  tripId: string,
  db: Pick<Prisma.TransactionClient, "transportBookingRecord"> = prisma,
) {
  const booking = await db.transportBookingRecord.findUnique({
    where: { id: bookingId },
    include: {
      provider: {
        select: { id: true, status: true, userId: true, user: { select: { status: true } } },
      },
      trips: {
        where: { id: tripId },
        select: {
          id: true,
          status: true,
          version: true,
          driverId: true,
          reservationId: true,
          vehicleId: true,
        },
      },
    },
  });
  if (!booking || booking.trips.length !== 1) return null;
  return { booking, trip: booking.trips[0] };
}

async function activeDriverContext(
  actorUserId: string,
  providerId: string,
  driverRecordId: string,
  db: Pick<Prisma.TransactionClient, "transportDriverAssociation"> = prisma,
) {
  return db.transportDriverAssociation.findFirst({
    where: {
      userId: actorUserId,
      providerId,
      driverRecordId,
      status: "ACTIVE",
    },
    select: { id: true },
  });
}

type LinkedTrip = NonNullable<Awaited<ReturnType<typeof loadBookingTrip>>>;
type EvidenceKind = z.infer<typeof evidenceKindSchema>;
const isStoredEvidence = (kind: EvidenceKind) =>
  kind === "PICKUP" || kind === "SIGNATURE" || kind === "PHOTO";

async function canSubmitEvidence(
  db: Pick<Prisma.TransactionClient, "user" | "transportDriverAssociation">,
  actorId: string,
  linked: LinkedTrip,
  kind: EvidenceKind,
) {
  const user = await db.user.findUnique({ where: { id: actorId }, select: { status: true } });
  if (
    user?.status !== "active" ||
    linked.booking.provider.status !== "APPROVED" ||
    linked.booking.provider.user.status !== "active"
  )
    return false;
  return kind === "PICKUP"
    ? Boolean(
        await activeDriverContext(actorId, linked.booking.providerId, linked.trip.driverId, db),
      )
    : linked.booking.customerId === actorId;
}

// This is the shared boundary for every stored proof. The key is a locator,
// never an attestation: verify the exact server-issued namespace and real S3 object.
async function verifyEvidenceStorage(
  reference: { storageKey?: string | null; contentType?: string | null; sizeBytes?: number | null },
  scope: { bookingId: string; tripId: string; submitterId: string; kind: EvidenceKind },
) {
  const { storageKey, contentType, sizeBytes } = reference;
  const extensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "application/pdf": "pdf",
  };
  if (
    !isStoredEvidence(scope.kind) ||
    !storageKey ||
    !contentType ||
    !sizeBytes ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    !Object.hasOwn(extensions, contentType) ||
    (scope.kind === "PHOTO" && contentType === "application/pdf")
  )
    throw new Error("Invalid evidence metadata");
  const parts = storageKey.split("/");
  const expected = [
    "transport-evidence",
    scope.bookingId,
    scope.tripId,
    scope.submitterId,
    scope.kind.toLowerCase(),
  ];
  if (
    parts.length !== 6 ||
    expected.some((part, index) => parts[index] !== part) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z]+$/.test(
      parts[5],
    ) ||
    !parts[5].endsWith(`.${extensions[contentType]}`)
  )
    throw new Error("Invalid evidence storage reference");
  const maxBytes = scope.kind === "PHOTO" ? 5_000_000 : 10_000_000;
  if (sizeBytes > maxBytes) throw new Error("Invalid evidence size");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const verified = await Promise.race([
      validateStoredObject(storageKey, contentType, maxBytes, sizeBytes, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Storage verification timed out"));
        }, 5000);
      }),
    ]);
    if (
      !verified ||
      verified.contentType !== contentType ||
      verified.sizeBytes !== sizeBytes ||
      !verified.etag
    )
      throw new Error("Storage verification unavailable");
    return {
      storageKey,
      storageContentType: verified.contentType,
      storageSizeBytes: verified.sizeBytes,
      storageETag: verified.etag,
      storageVersionId: verified.versionId,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function submitTransportEvidence(raw: unknown) {
  const parsed = submitEvidenceSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getSetting("transport.delivery.evidence.policy", evidencePolicySchema);
  if (!policy || !policy.allowedKinds.includes(input.kind))
    return { ok: false as const, code: "EVIDENCE_POLICY_UNAVAILABLE" as const };
  if (input.kind === "OTP" && (!policy.otp || policy.otp.verifier !== "HMAC_SHA256"))
    return { ok: false as const, code: "EVIDENCE_POLICY_UNAVAILABLE" as const };

  // No approved OTP dispatch adapter exists. Never claim a code was issued when
  // it cannot be delivered through a trusted channel. Existing pending codes
  // can still be verified by verifyTransportOtp.
  if (input.kind === "OTP")
    return { ok: false as const, code: "OTP_DELIVERY_UNAVAILABLE" as const };

  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const linked = await loadBookingTrip(input.bookingId, input.tripId);
  if (!linked) return { ok: false as const, code: "NOT_FOUND" as const };
  const { booking, trip } = linked;

  const pickupKinds = input.kind === "PICKUP";
  if (!(await canSubmitEvidence(prisma, actor.id, linked, input.kind)))
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  let storage: Awaited<ReturnType<typeof verifyEvidenceStorage>> | null = null;
  if (isStoredEvidence(input.kind)) {
    try {
      storage = await verifyEvidenceStorage(input, {
        bookingId: booking.id,
        tripId: trip.id,
        submitterId: actor.id,
        kind: input.kind,
      });
    } catch {
      return { ok: false as const, code: "EVIDENCE_INVALID" as const };
    }
  } else if (input.storageKey || input.contentType || input.sizeBytes) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }
  const canonicalRequest = JSON.stringify({
    ...input,
    policyVersion: policy.version,
    policyRevision: policy.revision,
  });

  try {
    return await prisma.$transaction(
      async (tx) => {
        const fresh = await loadBookingTrip(input.bookingId, input.tripId, tx);
        const freshPolicy = await getSetting(
          "transport.delivery.evidence.policy",
          evidencePolicySchema,
          tx,
        );
        if (
          !fresh ||
          JSON.stringify(freshPolicy) !== JSON.stringify(policy) ||
          fresh.booking.providerId !== booking.providerId ||
          fresh.booking.customerId !== booking.customerId ||
          fresh.trip.driverId !== trip.driverId ||
          !(await canSubmitEvidence(tx, actor.id, fresh, input.kind))
        )
          return { ok: false as const, code: "NOT_ALLOWED" as const };
        const existingReceipt = await tx.transportEvidenceReceipt.findUnique({
          where: {
            actorKind_actorId_operation_idempotencyKey: {
              actorKind: "USER",
              actorId: actor.id,
              operation: "transport.evidence.submit",
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existingReceipt) {
          if (existingReceipt.canonicalRequest !== canonicalRequest)
            return { ok: false as const, code: "IDEMPOTENCY_CONFLICT" as const };
          const current = await tx.transportEvidence.findUnique({
            where: { id: existingReceipt.evidenceId },
          });
          if (
            !current ||
            current.bookingId !== booking.id ||
            current.tripId !== trip.id ||
            current.submitterId !== actor.id ||
            current.kind !== input.kind ||
            (storage &&
              (current.storageKey !== storage.storageKey ||
                current.storageETag !== storage.storageETag ||
                current.storageVersionId !== storage.storageVersionId ||
                current.storageContentType !== storage.storageContentType ||
                current.storageSizeBytes !== storage.storageSizeBytes)) ||
            !["PENDING", "VERIFIED"].includes(current.status)
          )
            return { ok: false as const, code: "EVIDENCE_INVALID" as const };
          return { ok: true as const, replayed: true, evidence: existingReceipt.result };
        }

        const existing = await tx.transportEvidence.findFirst({
          where: {
            OR: [
              {
                bookingId: booking.id,
                kind: input.kind,
                ownershipReference: input.ownershipReference,
              },
              ...(storage ? [{ storageKey: storage.storageKey }] : []),
            ],
          },
        });
        if (existing) return { ok: false as const, code: "DUPLICATE_EVIDENCE" as const };

        const now = new Date();
        const evidence = await tx.transportEvidence.create({
          data: {
            id: `evidence_${crypto.randomUUID()}`,
            bookingId: booking.id,
            tripId: trip.id,
            providerId: booking.providerId,
            driverRecordId: pickupKinds ? trip.driverId : null,
            customerId: booking.customerId,
            submitterId: actor.id,
            kind: input.kind,
            status: "VERIFIED",
            ownershipReference: input.ownershipReference,
            ...storage,
            otpHash: null,
            expiresAt: null,
            retryCount: 0,
            maxRetries: 0,
            verifiedAt: now,
            version: 1,
            createdAt: now,
            updatedAt: now,
          },
        });
        await tx.transportEvidenceAudit.create({
          data: {
            evidenceId: evidence.id,
            sequence: 1,
            action: "submit",
            previousStatus: null,
            resultingStatus: evidence.status,
            previousVersion: 0,
            version: 1,
            actorKind: "USER",
            actorId: actor.id,
            authorizationRevision: "transport-evidence-v1",
            policyVersion: policy.version,
            recordedAt: now,
          },
        });
        await tx.transportEvidenceReceipt.create({
          data: {
            evidenceId: evidence.id,
            actorKind: "USER",
            actorId: actor.id,
            operation: "transport.evidence.submit",
            idempotencyKey: input.idempotencyKey,
            canonicalRequest,
            result: {
              id: evidence.id,
              kind: evidence.kind,
              status: evidence.status,
              version: evidence.version,
            },
          },
        });
        return {
          ok: true as const,
          replayed: false,
          evidence: {
            id: evidence.id,
            kind: evidence.kind,
            status: evidence.status,
            version: evidence.version,
          },
        };
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return { ok: false as const, code: "EVIDENCE_UNAVAILABLE" as const };
  }
}

export async function verifyTransportOtp(raw: unknown) {
  const parsed = verifyOtpSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getSetting("transport.delivery.evidence.policy", evidencePolicySchema);
  if (!policy || !policy.otp)
    return { ok: false as const, code: "EVIDENCE_POLICY_UNAVAILABLE" as const };
  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const linked = await loadBookingTrip(input.bookingId, input.tripId);
  if (!linked || linked.booking.customerId !== actor.id)
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  try {
    return await prisma.$transaction(
      async (tx) => {
        const existingReceipt = await tx.transportEvidenceReceipt.findUnique({
          where: {
            actorKind_actorId_operation_idempotencyKey: {
              actorKind: "USER",
              actorId: actor.id,
              operation: "transport.evidence.verify-otp",
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        const canonicalRequest = JSON.stringify({
          evidenceId: input.evidenceId,
          bookingId: input.bookingId,
          tripId: input.tripId,
          receiverId: actor.id,
          policyVersion: policy.version,
          policyRevision: policy.revision,
        });
        const fresh = await loadBookingTrip(input.bookingId, input.tripId, tx);
        const freshPolicy = await getSetting(
          "transport.delivery.evidence.policy",
          evidencePolicySchema,
          tx,
        );
        if (
          !fresh ||
          JSON.stringify(freshPolicy) !== JSON.stringify(policy) ||
          !policy.allowedKinds.includes("OTP") ||
          !(await canSubmitEvidence(tx, actor.id, fresh, "OTP"))
        )
          return { ok: false as const, code: "NOT_ALLOWED" as const };
        // Verification is one-time authorization; an old receipt never re-establishes it.
        if (existingReceipt)
          return {
            ok: false as const,
            code:
              existingReceipt.canonicalRequest === canonicalRequest
                ? ("OTP_INVALID" as const)
                : ("IDEMPOTENCY_CONFLICT" as const),
          };

        const evidence = await tx.transportEvidence.findUnique({ where: { id: input.evidenceId } });
        if (
          !evidence ||
          evidence.kind !== "OTP" ||
          evidence.bookingId !== input.bookingId ||
          evidence.tripId !== input.tripId ||
          evidence.customerId !== actor.id ||
          evidence.submitterId !== actor.id ||
          evidence.providerId !== fresh.booking.providerId ||
          evidence.consumedAt !== null ||
          evidence.status !== "PENDING"
        )
          return { ok: false as const, code: "OTP_INVALID" as const };
        if (!evidence.expiresAt || evidence.expiresAt <= new Date())
          return { ok: false as const, code: "OTP_EXPIRED" as const };
        if (evidence.retryCount >= evidence.maxRetries)
          return { ok: false as const, code: "OTP_RETRY_LIMIT" as const };

        const candidate = otpHash(input.code);
        const matches = evidence.otpHash !== null && secureEqual(candidate, evidence.otpHash);
        if (!matches) {
          const updatedVersion = evidence.version + 1;
          const retry = await tx.transportEvidence.updateMany({
            where: {
              id: evidence.id,
              version: evidence.version,
              status: "PENDING",
              expiresAt: { gt: new Date() },
            },
            data: {
              retryCount: evidence.retryCount + 1,
              version: updatedVersion,
              updatedAt: new Date(),
            },
          });
          if (retry.count !== 1) throw new Error("OTP retry conflict");
          await tx.transportEvidenceAudit.create({
            data: {
              evidenceId: evidence.id,
              sequence: updatedVersion,
              action: "otp-retry",
              previousStatus: evidence.status,
              resultingStatus: evidence.status,
              previousVersion: evidence.version,
              version: updatedVersion,
              actorKind: "USER",
              actorId: actor.id,
              authorizationRevision: "transport-evidence-v1",
              policyVersion: policy.version,
              recordedAt: new Date(),
            },
          });
          return { ok: false as const, code: "OTP_INVALID" as const };
        }

        const now = new Date();
        const verified = await tx.transportEvidence.updateMany({
          where: {
            id: evidence.id,
            version: evidence.version,
            status: "PENDING",
            expiresAt: { gt: now },
            consumedAt: null,
          },
          data: {
            status: "VERIFIED",
            otpHash: null,
            verifiedAt: now,
            version: evidence.version + 1,
            updatedAt: now,
          },
        });
        if (verified.count !== 1) throw new Error("OTP verification conflict");
        const updated = { version: evidence.version + 1 };
        await tx.transportOtpVerification.create({
          data: {
            id: crypto.randomUUID(),
            evidenceId: evidence.id,
            bookingId: input.bookingId,
            tripId: input.tripId,
            receiverId: actor.id,
            expiresAt: evidence.expiresAt,
          },
        });
        await tx.transportEvidenceAudit.create({
          data: {
            evidenceId: evidence.id,
            sequence: updated.version,
            action: "verify-otp",
            previousStatus: evidence.status,
            resultingStatus: "VERIFIED",
            previousVersion: evidence.version,
            version: updated.version,
            actorKind: "USER",
            actorId: actor.id,
            authorizationRevision: "transport-evidence-v1",
            policyVersion: policy.version,
            recordedAt: now,
          },
        });
        await tx.transportEvidenceReceipt.create({
          data: {
            evidenceId: evidence.id,
            actorKind: "USER",
            actorId: actor.id,
            operation: "transport.evidence.verify-otp",
            idempotencyKey: input.idempotencyKey,
            canonicalRequest,
            result: {
              id: evidence.id,
              kind: evidence.kind,
              status: "VERIFIED",
              version: updated.version,
            },
          },
        });
        return {
          ok: true as const,
          replayed: false,
          evidence: {
            id: evidence.id,
            kind: evidence.kind,
            status: "VERIFIED",
            version: updated.version,
          },
        };
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return { ok: false as const, code: "OTP_UNAVAILABLE" as const };
  }
}

export async function confirmTransportDelivery(raw: unknown) {
  return consumeTransportMilestone(raw, false);
}

export async function confirmTransportPickup(raw: unknown) {
  return consumeTransportMilestone(raw, true);
}

async function consumeTransportMilestone(raw: unknown, pickup: boolean) {
  const targetStatus = pickup ? "pickup-completed" : "delivery-completed";
  const purpose = pickup ? "pickup-confirmation" : "delivery-confirmation";
  const operation = pickup ? "transport.pickup.confirm" : "transport.delivery.confirm";
  const authorizationKind = pickup ? "PICKUP" : "CONFIRMATION";
  const parsed = confirmDeliverySchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getSetting("transport.delivery.tracking.policy", trackingPolicySchema);
  if (!policy) return { ok: false as const, code: "TRACKING_POLICY_UNAVAILABLE" as const };
  const evidencePolicy = await getSetting(
    "transport.delivery.evidence.policy",
    evidencePolicySchema,
  );
  if (!evidencePolicy) return { ok: false as const, code: "EVIDENCE_POLICY_UNAVAILABLE" as const };
  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const linked = await loadBookingTrip(input.bookingId, input.tripId);
  if (!linked || !(await canSubmitEvidence(prisma, actor.id, linked, authorizationKind)))
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  const snapshot = await prisma.transportEvidence.findUnique({ where: { id: input.evidenceId } });
  if (
    !snapshot ||
    snapshot.bookingId !== input.bookingId ||
    snapshot.tripId !== input.tripId ||
    snapshot.providerId !== linked.booking.providerId ||
    snapshot.customerId !== linked.booking.customerId ||
    snapshot.submitterId !== actor.id ||
    snapshot.driverRecordId !== (pickup ? linked.trip.driverId : null) ||
    (pickup ? snapshot.kind !== "PICKUP" : snapshot.kind === "PICKUP") ||
    !evidencePolicy.allowedKinds.includes(snapshot.kind) ||
    !snapshot.verifiedAt ||
    !["VERIFIED", "CONSUMED"].includes(snapshot.status) ||
    (snapshot.expiresAt && snapshot.expiresAt <= new Date())
  )
    return { ok: false as const, code: "EVIDENCE_INVALID" as const };
  if (isStoredEvidence(snapshot.kind)) {
    try {
      const verified = await verifyEvidenceStorage(
        {
          storageKey: snapshot.storageKey,
          contentType: snapshot.storageContentType,
          sizeBytes: snapshot.storageSizeBytes,
        },
        snapshot,
      );
      if (
        !snapshot.storageETag ||
        verified.storageETag !== snapshot.storageETag ||
        verified.storageVersionId !== snapshot.storageVersionId
      )
        throw new Error("Evidence object changed");
    } catch {
      return { ok: false as const, code: "EVIDENCE_INVALID" as const };
    }
  }
  const canonicalRequest = JSON.stringify({
    ...input,
    policyVersion: policy.version,
    evidencePolicyVersion: evidencePolicy.version,
    evidencePolicyRevision: evidencePolicy.revision,
  });

  try {
    return await prisma.$transaction(
      async (tx) => {
        const fresh = await loadBookingTrip(input.bookingId, input.tripId, tx);
        const freshPolicy = await getSetting(
          "transport.delivery.tracking.policy",
          trackingPolicySchema,
          tx,
        );
        const freshEvidencePolicy = await getSetting(
          "transport.delivery.evidence.policy",
          evidencePolicySchema,
          tx,
        );
        if (
          !fresh ||
          JSON.stringify(freshPolicy) !== JSON.stringify(policy) ||
          JSON.stringify(freshEvidencePolicy) !== JSON.stringify(evidencePolicy) ||
          fresh.booking.providerId !== linked.booking.providerId ||
          fresh.trip.driverId !== linked.trip.driverId ||
          fresh.trip.vehicleId !== linked.trip.vehicleId ||
          fresh.trip.reservationId !== linked.trip.reservationId ||
          !(await canSubmitEvidence(tx, actor.id, fresh, authorizationKind))
        )
          return { ok: false as const, code: "NOT_ALLOWED" as const };
        const existingReceipt = await tx.transportTrackingReceipt.findUnique({
          where: {
            actorKind_actorId_operation_idempotencyKey: {
              actorKind: "USER",
              actorId: actor.id,
              operation: operation,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        const evidence = await tx.transportEvidence.findUnique({ where: { id: input.evidenceId } });
        const otpReceipt =
          snapshot.kind === "OTP"
            ? await tx.transportOtpVerification.findUnique({
                where: { evidenceId: input.evidenceId },
              })
            : null;
        if (
          snapshot.kind === "OTP" &&
          (!otpReceipt ||
            otpReceipt.bookingId !== input.bookingId ||
            otpReceipt.tripId !== input.tripId ||
            otpReceipt.receiverId !== actor.id ||
            otpReceipt.revokedAt ||
            otpReceipt.expiresAt <= new Date() ||
            (existingReceipt
              ? !otpReceipt.consumedAt || otpReceipt.consumptionKey !== input.idempotencyKey
              : Boolean(otpReceipt.consumedAt)))
        )
          return { ok: false as const, code: "OTP_INVALID" as const };
        if (existingReceipt) {
          if (existingReceipt.canonicalRequest !== canonicalRequest)
            return { ok: false as const, code: "IDEMPOTENCY_CONFLICT" as const };
          if (
            !evidence ||
            evidence.status !== "CONSUMED" ||
            !evidence.consumedAt ||
            evidence.consumedPurpose !== purpose ||
            evidence.bookingId !== input.bookingId ||
            evidence.tripId !== input.tripId ||
            evidence.customerId !== fresh.booking.customerId ||
            evidence.submitterId !== actor.id ||
            evidence.providerId !== fresh.booking.providerId ||
            evidence.driverRecordId !== (pickup ? fresh.trip.driverId : null) ||
            evidence.kind !== snapshot.kind ||
            evidence.verifiedAt?.getTime() !== snapshot.verifiedAt?.getTime() ||
            evidence.storageKey !== snapshot.storageKey ||
            evidence.storageETag !== snapshot.storageETag ||
            evidence.storageVersionId !== snapshot.storageVersionId ||
            evidence.storageContentType !== snapshot.storageContentType ||
            evidence.storageSizeBytes !== snapshot.storageSizeBytes ||
            (evidence.expiresAt && evidence.expiresAt <= new Date())
          )
            return { ok: false as const, code: "EVIDENCE_INVALID" as const };
          return { ok: true as const, replayed: true, delivery: existingReceipt.result };
        }
        if (fresh.trip.version !== input.expectedVersion)
          return { ok: false as const, code: "CONFLICT" as const };
        if (!(policy.transitions[fresh.trip.status] ?? []).includes(targetStatus))
          return { ok: false as const, code: "INVALID_TRACKING_TRANSITION" as const };

        if (
          !evidence ||
          evidence.bookingId !== input.bookingId ||
          evidence.tripId !== input.tripId ||
          evidence.customerId !== fresh.booking.customerId ||
          evidence.status !== "VERIFIED" ||
          evidence.consumedAt !== null ||
          evidence.consumedPurpose !== null ||
          (evidence.expiresAt && evidence.expiresAt <= new Date()) ||
          JSON.stringify(evidence) !== JSON.stringify(snapshot)
        )
          return { ok: false as const, code: "EVIDENCE_INVALID" as const };

        const now = new Date();
        if (otpReceipt) {
          const receiptConsumed = await tx.transportOtpVerification.updateMany({
            where: {
              id: otpReceipt.id,
              evidenceId: input.evidenceId,
              bookingId: input.bookingId,
              tripId: input.tripId,
              receiverId: actor.id,
              consumedAt: null,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            data: { consumedAt: now, consumptionKey: input.idempotencyKey },
          });
          if (receiptConsumed.count !== 1) throw new Error("OTP receipt consumption conflict");
        }
        const consumed = await tx.transportEvidence.updateMany({
          where: {
            id: evidence.id,
            version: evidence.version,
            status: "VERIFIED",
            consumedAt: null,
            consumedPurpose: null,
            expiresAt: evidence.expiresAt ? { gt: now } : null,
            bookingId: input.bookingId,
            tripId: input.tripId,
          },
          data: {
            status: "CONSUMED",
            consumedAt: now,
            consumedPurpose: purpose,
            version: evidence.version + 1,
            updatedAt: now,
          },
        });
        if (consumed.count !== 1) throw new Error("Evidence consumption conflict");
        await tx.transportEvidenceAudit.create({
          data: {
            evidenceId: evidence.id,
            sequence: evidence.version + 1,
            action: `consume-${purpose}`,
            previousStatus: evidence.status,
            resultingStatus: "CONSUMED",
            previousVersion: evidence.version,
            version: evidence.version + 1,
            actorKind: "USER",
            actorId: actor.id,
            authorizationRevision: "transport-evidence-v1",
            policyVersion: policy.version,
            recordedAt: now,
          },
        });
        const updatedTrip = await tx.transportTrip.updateMany({
          where: {
            id: fresh.trip.id,
            bookingId: input.bookingId,
            version: input.expectedVersion,
            status: fresh.trip.status,
            driverId: fresh.trip.driverId,
          },
          data: {
            status: targetStatus,
            version: input.expectedVersion + 1,
            updatedAt: now,
          },
        });
        // Throw after any write so a lost race cannot commit consumption on its own.
        if (updatedTrip.count !== 1) throw new Error("Trip transition conflict");
        const sequence = await tx.transportTrackingEvent.count({
          where: { tripId: linked.trip.id },
        });
        const event = await tx.transportTrackingEvent.create({
          data: {
            id: `tracking_${crypto.randomUUID()}`,
            bookingId: linked.booking.id,
            tripId: linked.trip.id,
            providerId: linked.booking.providerId,
            customerId: linked.booking.customerId,
            sequence: sequence + 1,
            status: targetStatus,
            previousStatus: fresh.trip.status,
            visibility: "customer",
            actorKind: "USER",
            actorId: actor.id,
            eventAt: new Date(input.eventAt),
            recordedAt: now,
          },
        });
        await tx.transportTrackingReceipt.create({
          data: {
            tripId: linked.trip.id,
            actorKind: "USER",
            actorId: actor.id,
            operation: operation,
            idempotencyKey: input.idempotencyKey,
            canonicalRequest,
            result: {
              id: event.id,
              status: targetStatus,
              sequence: event.sequence,
              evidenceId: evidence.id,
            },
          },
        });
        await enqueueAndDispatchTransportNotifications(tx, [
          {
            resourceKind: "booking",
            resourceId: linked.booking.id,
            bookingId: linked.booking.id,
            recipientUserId: linked.booking.customerId,
            template: pickup ? "pickup.confirmed" : "delivery.completed",
            sequence: event.sequence,
            policyVersion: policy.version,
          },
        ]);
        return {
          ok: true as const,
          replayed: false,
          delivery: {
            id: event.id,
            status: targetStatus,
            sequence: event.sequence,
            evidenceId: evidence.id,
          },
        };
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return {
      ok: false as const,
      code: pickup
        ? ("PICKUP_CONFIRMATION_UNAVAILABLE" as const)
        : ("DELIVERY_CONFIRMATION_UNAVAILABLE" as const),
    };
  }
}

export async function recordTransportTracking(raw: unknown) {
  const parsed = trackingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getSetting("transport.delivery.tracking.policy", trackingPolicySchema);
  if (!policy) return { ok: false as const, code: "TRACKING_POLICY_UNAVAILABLE" as const };
  if (!Object.hasOwn(policy.transitions, input.status) && input.status !== policy.initialStatus)
    return { ok: false as const, code: "INVALID_TRACKING_TRANSITION" as const };

  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const linked = await loadBookingTrip(input.bookingId, input.tripId);
  if (!linked) return { ok: false as const, code: "NOT_FOUND" as const };
  const { booking, trip } = linked;
  const isCustomer = booking.customerId === actor.id;
  const isProvider = booking.provider.userId === actor.id;
  const isOperations = actor.role === "super_admin";
  const isActiveDriver = Boolean(
    await activeDriverContext(actor.id, booking.providerId, trip.driverId),
  );
  if (!isCustomer && !isProvider && !isOperations && !isActiveDriver)
    return { ok: false as const, code: "NOT_ALLOWED" as const };
  if (trip.version !== input.expectedVersion)
    return { ok: false as const, code: "CONFLICT" as const };

  // Tracking may observe the current state. It cannot establish a milestone
  // without the evidence-consuming mutation adapter, including policy aliases.
  if (input.status !== trip.status) return { ok: false as const, code: "NOT_ALLOWED" as const };

  try {
    return await prisma.$transaction(
      async (tx) => {
        const existingReceipt = await tx.transportTrackingReceipt.findUnique({
          where: {
            actorKind_actorId_operation_idempotencyKey: {
              actorKind: "USER",
              actorId: actor.id,
              operation: "transport.tracking.record",
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existingReceipt)
          return { ok: true as const, replayed: true, tracking: existingReceipt.result };

        const current = await tx.transportTrip.findUnique({ where: { id: trip.id } });
        if (
          !current ||
          current.version !== input.expectedVersion ||
          current.status !== input.status
        )
          return { ok: false as const, code: "CONFLICT" as const };
        const previousCount = await tx.transportTrackingEvent.count({ where: { tripId: trip.id } });
        const sequence = previousCount + 1;
        await tx.transportTrip.update({
          where: { id: trip.id },
          data: { status: input.status, version: input.expectedVersion + 1, updatedAt: new Date() },
        });
        await tx.transportBookingRecord.update({
          where: { id: booking.id },
          data: { updatedAt: new Date() },
        });
        const event = await tx.transportTrackingEvent.create({
          data: {
            id: `tracking_${crypto.randomUUID()}`,
            bookingId: booking.id,
            tripId: trip.id,
            providerId: booking.providerId,
            customerId: booking.customerId,
            sequence,
            status: input.status,
            previousStatus: trip.status,
            visibility: input.visibility,
            actorKind: "USER",
            actorId: actor.id,
            eventAt: new Date(input.eventAt),
            recordedAt: new Date(),
          },
        });
        await tx.transportTrackingReceipt.create({
          data: {
            tripId: trip.id,
            actorKind: "USER",
            actorId: actor.id,
            operation: "transport.tracking.record",
            idempotencyKey: input.idempotencyKey,
            canonicalRequest: JSON.stringify({
              bookingId: booking.id,
              tripId: trip.id,
              status: input.status,
              expectedVersion: input.expectedVersion,
              eventAt: input.eventAt,
            }),
            result: {
              id: event.id,
              status: event.status,
              sequence: event.sequence,
              version: input.expectedVersion + 1,
            },
          },
        });
        return {
          ok: true as const,
          replayed: false,
          tracking: {
            id: event.id,
            status: event.status,
            sequence: event.sequence,
            version: input.expectedVersion + 1,
          },
        };
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return { ok: false as const, code: "TRACKING_UNAVAILABLE" as const };
  }
}

export async function listTransportEvidenceAndTracking(bookingId: string) {
  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const booking = await prisma.transportBookingRecord.findUnique({
    where: { id: bookingId },
    include: {
      provider: { select: { id: true, userId: true, status: true } },
      trips: { select: { id: true, status: true, version: true } },
    },
  });
  if (!booking) return { ok: false as const, code: "NOT_FOUND" as const };
  const isCustomer = booking.customerId === actor.id;
  const isProvider = booking.provider.userId === actor.id;
  const isOperations =
    actor.role === "super_admin" ||
    Boolean(
      await prisma.staffGrant.findFirst({
        where: {
          userId: actor.id,
          permission: "OPERATIONS",
          scopeKey: { in: ["transport", "logistics-delivery", "global"] },
        },
        select: { id: true },
      }),
    );
  let isAssignedDriver = false;
  for (const trip of booking.trips) {
    const fullTrip = await prisma.transportTrip.findUnique({
      where: { id: trip.id },
      select: { driverId: true },
    });
    if (fullTrip && (await activeDriverContext(actor.id, booking.providerId, fullTrip.driverId)))
      isAssignedDriver = true;
  }
  if (!isCustomer && !isProvider && !isOperations && !isAssignedDriver)
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  const [evidence, tracking] = await Promise.all([
    prisma.transportEvidence.findMany({
      where: { bookingId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        tripId: true,
        kind: true,
        status: true,
        ownershipReference: true,
        verifiedAt: true,
        consumedAt: true,
        consumedPurpose: true,
        expiresAt: true,
        version: true,
        createdAt: true,
      },
    }),
    prisma.transportTrackingEvent.findMany({
      where: { bookingId },
      orderBy: { sequence: "asc" },
      take: 100,
    }),
  ]);
  return {
    ok: true as const,
    trips: booking.trips,
    evidence: evidence.map((row) => ({
      ...row,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      consumedAt: row.consumedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    tracking: tracking
      .filter(
        (row) =>
          isOperations ||
          isProvider ||
          row.visibility === "public" ||
          (row.visibility === "customer" && isCustomer) ||
          (row.visibility === "provider" && isProvider),
      )
      .map((row) => ({
        id: row.id,
        tripId: row.tripId,
        sequence: row.sequence,
        status: row.status,
        previousStatus: row.previousStatus,
        eventAt: row.eventAt.toISOString(),
        recordedAt: row.recordedAt.toISOString(),
      })),
  };
}
