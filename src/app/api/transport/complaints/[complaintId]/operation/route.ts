import { z } from "zod";

import { operateTransportComplaint } from "@/lib/application/goods-complaints-server";
import { handleTransportMutation } from "@/lib/application/transport-http";

const operationSchema = z.enum([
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

const requestSchema = z
  .strictObject({
    operation: operationSchema,
    expectedVersion: z.number().int().positive().max(2147483646),
    idempotencyKey: z
      .string()
      .min(16)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/),
    reason: z.string().trim().min(1).max(2000).nullable().optional(),
    investigatorId: z.string().min(1).max(128).nullable().optional(),
    findings: z.string().trim().min(1).max(8000).nullable().optional(),
    evidence: z
      .array(
        z.strictObject({
          kind: z.enum(["proof", "inspection", "delivery", "receiving", "handover"]),
          id: z.string().min(1).max(128),
        }),
      )
      .max(20)
      .optional(),
    resolutionProposal: z.string().trim().min(1).max(4000).nullable().optional(),
  })
  .superRefine((input, context) => {
    if (input.operation === "assign-investigator" && !input.investigatorId)
      context.addIssue({ code: "custom", message: "investigatorId is required" });
    if (input.operation === "record-findings" && !input.findings)
      context.addIssue({ code: "custom", message: "findings is required" });
    if (input.operation === "propose-resolution" && !input.resolutionProposal)
      context.addIssue({ code: "custom", message: "resolutionProposal is required" });
    if (input.operation === "review-evidence" && (!input.evidence || input.evidence.length === 0))
      context.addIssue({ code: "custom", message: "evidence is required" });
  });

export async function POST(
  request: Request,
  context: { params: Promise<{ complaintId: string }> },
) {
  const { complaintId } = await context.params;
  return handleTransportMutation(request, async (input) => {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, code: "INVALID_INPUT" };
    return operateTransportComplaint({
      complaintId,
      operation: parsed.data.operation,
      expectedVersion: parsed.data.expectedVersion,
      idempotencyKey: parsed.data.idempotencyKey,
      reason: parsed.data.reason ?? null,
      investigatorId: parsed.data.investigatorId ?? null,
      findings: parsed.data.findings ?? null,
      evidence: parsed.data.evidence ?? [],
      resolutionProposal: parsed.data.resolutionProposal ?? null,
    });
  });
}
