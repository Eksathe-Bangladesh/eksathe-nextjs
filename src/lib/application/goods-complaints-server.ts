import "server-only";
import { headers } from "next/headers";
import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import {
  validateComplaintProjectionPolicy,
  validateGoodsComplaintPolicy,
} from "@/lib/domain/goods-complaint";
import { prisma } from "@/lib/prisma";

import { createGoodsComplaintService, type GoodsComplaintDependencies } from "./goods-complaints";
import { goodsComplaintsPrismaRepository } from "./goods-complaints-prisma";

const configuredEligibilitySchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  allowedCategories: z
    .array(
      z.enum([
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
      ]),
    )
    .min(1),
});
const configuredDeadlineSchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  allowedCategories: z
    .array(
      z.enum([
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
      ]),
    )
    .min(1),
});
const configuredDuplicateSchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  mode: z.enum(["DISABLED", "ACTOR_CATEGORY_BOOKING"]),
});
const complaintActionSchema = z.enum([
  "create",
  "read",
  "review",
  "assign-investigator",
  "record-findings",
  "review-evidence",
  "escalate",
  "propose-resolution",
  "approve-resolution",
  "reject-resolution",
  "close",
  "reopen",
]);
const configuredActionAuthorizationSchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  customerActions: z.array(complaintActionSchema),
  providerActions: z.array(complaintActionSchema),
  operationsActions: z.array(complaintActionSchema),
});
const configuredReferenceSchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  allowedKinds: z.array(z.enum(["booking", "trip", "pickup", "receiving", "custody"])),
});
const configuredEvidenceSchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  mode: z.enum(["DISABLED", "TRUSTED_GATEWAY"]),
  requiredOperations: z.array(
    z.enum([
      "review",
      "assign-investigator",
      "record-findings",
      "review-evidence",
      "escalate",
      "propose-resolution",
      "approve-resolution",
      "reject-resolution",
      "close",
      "reopen",
    ]),
  ),
  allowedKinds: z.array(z.enum(["proof", "inspection", "delivery", "receiving", "handover"])),
});

export type ComplaintConfiguration = {
  policy: ReturnType<typeof validateGoodsComplaintPolicy>;
  projections: GoodsComplaintDependencies["projections"];
  eligibility: z.output<typeof configuredEligibilitySchema>;
  deadlines: z.output<typeof configuredDeadlineSchema>;
  duplicates: z.output<typeof configuredDuplicateSchema>;
  actions: z.output<typeof configuredActionAuthorizationSchema>;
  references: z.output<typeof configuredReferenceSchema>;
  evidence: z.output<typeof configuredEvidenceSchema>;
};

export async function loadGoodsComplaintConfiguration(): Promise<ComplaintConfiguration | null> {
  const [
    rawPolicy,
    rawProjections,
    rawEligibility,
    rawDeadlines,
    rawDuplicates,
    rawActions,
    rawReferences,
    rawEvidence,
  ] = await Promise.all([
    getSetting("goods.complaint.policy"),
    getSetting("goods.complaint.projections"),
    getSetting("goods.complaint.eligibility"),
    getSetting("goods.complaint.deadlines"),
    getSetting("goods.complaint.duplicates"),
    getSetting("goods.complaint.actions"),
    getSetting("goods.complaint.references"),
    getSetting("goods.complaint.evidence"),
  ]);
  try {
    const policy = validateGoodsComplaintPolicy(rawPolicy);
    if (!rawProjections || typeof rawProjections !== "object" || Array.isArray(rawProjections))
      return null;
    const projections: GoodsComplaintDependencies["projections"] = {};
    for (const audience of [
      "customer",
      "provider",
      "driver",
      "delivery-agent",
      "warehouse",
      "operations",
    ] as const) {
      const raw = (rawProjections as Record<string, unknown>)[audience];
      if (!raw) return null;
      projections[audience] = validateComplaintProjectionPolicy(raw);
    }
    const eligibility = configuredEligibilitySchema.safeParse(rawEligibility);
    const deadlines = configuredDeadlineSchema.safeParse(rawDeadlines);
    const duplicates = configuredDuplicateSchema.safeParse(rawDuplicates);
    const actions = configuredActionAuthorizationSchema.safeParse(rawActions);
    const references = configuredReferenceSchema.safeParse(rawReferences);
    const evidence = configuredEvidenceSchema.safeParse(rawEvidence);
    if (
      !eligibility.success ||
      !deadlines.success ||
      !duplicates.success ||
      !actions.success ||
      !references.success ||
      !evidence.success
    )
      return null;
    for (const configured of [
      actions.data.customerActions,
      actions.data.providerActions,
      actions.data.operationsActions,
    ]) {
      if (new Set(configured).size !== configured.length) return null;
    }
    if (
      new Set(references.data.allowedKinds).size !== references.data.allowedKinds.length ||
      new Set(evidence.data.requiredOperations).size !== evidence.data.requiredOperations.length ||
      new Set(evidence.data.allowedKinds).size !== evidence.data.allowedKinds.length
    )
      return null;
    return {
      policy,
      projections,
      eligibility: eligibility.data,
      deadlines: deadlines.data,
      duplicates: duplicates.data,
      actions: actions.data,
      references: references.data,
      evidence: evidence.data,
    };
  } catch {
    return null;
  }
}

async function getSetting(key: string) {
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

async function getAuthenticatedActor() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, status: true },
  });
  if (!user || user.status !== "active") return null;
  return { kind: "USER" as const, authenticatedUserId: user.id };
}

export async function getGoodsComplaintService() {
  const configuration = await loadGoodsComplaintConfiguration();
  if (!configuration) throw new Error("Complaint configuration unavailable");
  const {
    policy,
    projections,
    eligibility,
    deadlines,
    duplicates,
    actions: actionPolicy,
    references: referencePolicy,
    evidence: evidencePolicy,
  } = configuration;

  const deps: GoodsComplaintDependencies = {
    policy,
    projections,
    identity: { getActor: getAuthenticatedActor },
    authorization: {
      authorize: async ({ actor, action, complaint }) => {
        if (!actor || actor.kind !== "USER") return null;
        const user = await prisma.user.findUnique({
          where: { id: actor.userId },
          select: { id: true, status: true, role: true },
        });
        if (!user || user.status !== "active") return null;
        if (action === "create") {
          if (!actionPolicy.customerActions.includes("create")) return null;
          return {
            action,
            audience: "customer",
            revision: "complaint-auth-v1",
            complaintIds: [],
            allowedFields: [
              "id",
              "reference",
              "category",
              "createdAt",
              "status",
              "version",
              "history",
            ],
            allowedHistoryOperations: ["registered"],
            allowedHistoryFields: ["id", "reference", "category", "status", "version"],
          };
        }
        if (!complaint) return null;
        const isOwner =
          complaint.complainant.kind === "USER" && complaint.complainant.userId === actor.userId;
        let isProvider = false;
        for (const reference of complaint.references) {
          if (reference.kind !== "booking") continue;
          const booking = await prisma.transportBookingRecord.findUnique({
            where: { id: reference.id },
            select: {
              providerId: true,
              provider: { select: { userId: true } },
            },
          });
          if (booking?.provider.userId === actor.userId || booking?.providerId) {
            const profile = await prisma.providerProfile.findUnique({
              where: { userId: actor.userId },
              select: { id: true, status: true },
            });
            if (profile?.status === "APPROVED" && booking.providerId === profile.id)
              isProvider = true;
          }
        }
        const isOperations =
          user.role === "super_admin" ||
          Boolean(
            await prisma.staffGrant.findFirst({
              where: {
                userId: actor.userId,
                permission: "OPERATIONS",
                scopeKey: { in: ["transport", "logistics-delivery", "global"] },
              },
              select: { id: true },
            }),
          );
        let allowedActions: z.output<typeof complaintActionSchema>[] = [];
        let audience: "customer" | "provider" | "operations";
        if (isOwner) {
          audience = "customer";
          allowedActions = actionPolicy.customerActions;
        } else if (isProvider) {
          audience = "provider";
          allowedActions = actionPolicy.providerActions;
        } else if (isOperations) {
          audience = "operations";
          allowedActions = actionPolicy.operationsActions;
        } else {
          return null;
        }
        if (action !== "read" && !allowedActions.includes(action)) return null;
        if (action === "read" && !allowedActions.includes("read")) return null;
        return {
          action,
          audience,
          revision: "complaint-auth-v1",
          complaintIds: [complaint.id],
          allowedFields: isOwner
            ? [
                "id",
                "reference",
                "category",
                "description",
                "createdAt",
                "status",
                "version",
                "history",
              ]
            : isProvider
              ? ["id", "reference", "category", "status", "version", "history"]
              : [
                  "id",
                  "reference",
                  "category",
                  "description",
                  "createdAt",
                  "status",
                  "version",
                  "linkedReferences",
                  "history",
                  "investigationFindings",
                  "resolutionProposal",
                  "evidenceReferences",
                  "investigatorId",
                  "reason",
                  "decision",
                ],
          allowedHistoryOperations: isOwner
            ? ["registered", "escalate", "close", "reopen"]
            : isProvider
              ? ["registered", "record-findings", "review-evidence", "propose-resolution"]
              : ["registered", ...policy.operations.map((rule) => rule.operation)],
          allowedHistoryFields: isOwner
            ? ["id", "reference", "category", "status", "version"]
            : [
                "id",
                "reference",
                "category",
                "description",
                "createdAt",
                "status",
                "version",
                "investigationFindings",
                "resolutionProposal",
                "evidenceReferences",
                "investigatorId",
                "reason",
                "decision",
              ],
        };
      },
    },
    references: {
      validate: async ({ references, actor }) => {
        if (actor.kind !== "USER") return null;
        const verified: {
          kind: "booking" | "shipment" | "trip" | "pickup" | "receiving" | "custody";
          id: string;
          revision: string;
        }[] = [];
        for (const reference of references) {
          if (!(referencePolicy.allowedKinds as readonly string[]).includes(reference.kind))
            return null;
          if (reference.kind === "booking") {
            const booking = await prisma.transportBookingRecord.findUnique({
              where: { id: reference.id },
              select: { id: true, customerId: true, version: true },
            });
            if (!booking || booking.customerId !== actor.userId) return null;
            verified.push({ kind: "booking", id: booking.id, revision: String(booking.version) });
          } else if (reference.kind === "trip") {
            const trip = await prisma.transportTrip.findUnique({
              where: { id: reference.id },
              select: { id: true, booking: { select: { customerId: true, version: true } } },
            });
            if (!trip || trip.booking.customerId !== actor.userId) return null;
            verified.push({ kind: "trip", id: trip.id, revision: String(trip.booking.version) });
          } else {
            return null;
          }
        }
        return verified;
      },
    },
    eligibility: {
      evaluate: async ({ category }) => ({
        eligible: eligibility.allowedCategories.includes(category),
        policyVersion: policy.version,
        revision: eligibility.revision,
      }),
    },
    deadlines: {
      evaluate: async ({ category }) => ({
        eligible: deadlines.allowedCategories.includes(category),
        policyVersion: policy.version,
        revision: deadlines.revision,
      }),
    },
    duplicates: {
      key: async ({ actor, request, references }) => {
        if (duplicates.mode === "DISABLED") return null;
        if (actor.kind !== "USER") return null;
        const booking = references.find((reference) => reference.kind === "booking");
        if (!booking) return null;
        return `cmp:${actor.userId}:${request.category}:${booking.id}`;
      },
    },
    evidence: {
      verify: async ({ handles, operation }) => {
        if (handles.length === 0) {
          return evidencePolicy.requiredOperations.includes(operation) ? null : [];
        }
        if (evidencePolicy.mode !== "TRUSTED_GATEWAY") return null;
        if (handles.some((handle) => !evidencePolicy.allowedKinds.includes(handle.kind)))
          return null;
        return null;
      },
    },
    repository: goodsComplaintsPrismaRepository,
    identifiers: {
      generateComplaintId: async () => `complaint_${crypto.randomUUID()}`,
      generateComplaintReference: async () =>
        `EKS-CMP-${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`,
    },
    clock: { now: () => new Date().toISOString() },
  };

  return createGoodsComplaintService(deps);
}

export async function createTransportComplaint(raw: unknown) {
  let service;
  try {
    service = await getGoodsComplaintService();
  } catch {
    return { ok: false as const, code: "COMPLAINT_UNAVAILABLE" as const };
  }
  return service.create(raw);
}

export async function listTransportComplaints() {
  const actor = await getAuthenticatedActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const user = await prisma.user.findUnique({
    where: { id: actor.authenticatedUserId },
    select: {
      id: true,
      status: true,
      role: true,
      transportBookings: { select: { id: true, providerId: true } },
    },
  });
  if (!user || user.status !== "active")
    return { ok: false as const, code: "COMPLAINT_UNAVAILABLE" as const };
  const isOperations =
    user.role === "super_admin" ||
    Boolean(
      await prisma.staffGrant.findFirst({
        where: {
          userId: actor.authenticatedUserId,
          permission: "OPERATIONS",
          scopeKey: { in: ["transport", "logistics-delivery", "global"] },
        },
        select: { id: true },
      }),
    );
  let where: Prisma.TransportGoodsComplaintWhereInput;
  if (isOperations) {
    where = {};
  } else {
    const provider = await prisma.providerProfile.findUnique({
      where: { userId: actor.authenticatedUserId },
      select: { id: true, status: true },
    });
    if (provider?.status === "APPROVED") {
      const bookingIds = await prisma.transportBookingRecord.findMany({
        where: { providerId: provider.id },
        select: { id: true },
      });
      const ids = bookingIds.map((booking) => booking.id);
      const rows = await prisma.transportGoodsComplaint.findMany({
        where: {},
        orderBy: { updatedAt: "desc" },
        take: 100,
      });
      const visibleRows = rows.filter(
        (row) =>
          row.complainantId === actor.authenticatedUserId ||
          (Array.isArray(row.references)
            ? row.references.some(
                (reference) =>
                  typeof reference === "object" &&
                  reference !== null &&
                  "kind" in reference &&
                  reference.kind === "booking" &&
                  "id" in reference &&
                  typeof reference.id === "string" &&
                  ids.includes(reference.id),
              )
            : false),
      );
      const merged = new Map(visibleRows.map((row) => [row.id, row]));
      return {
        ok: true as const,
        complaints: [...merged.values()].map((row) => ({
          id: row.id,
          reference: row.reference,
          category: row.category,
          description: row.description,
          status: row.status,
          version: row.version,
          references: row.references,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    } else {
      where = { complainantId: actor.authenticatedUserId };
    }
  }
  const rows = await prisma.transportGoodsComplaint.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return {
    ok: true as const,
    complaints: rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      category: row.category,
      description: row.description,
      status: row.status,
      version: row.version,
      references: row.references,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function operateTransportComplaint(raw: unknown) {
  let service;
  try {
    service = await getGoodsComplaintService();
  } catch {
    return { ok: false as const, code: "COMPLAINT_UNAVAILABLE" as const };
  }
  return service.operate(raw);
}
