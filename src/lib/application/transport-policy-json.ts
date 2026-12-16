import { z } from "zod";

import { validateDriverPolicy } from "@/lib/domain/transport-driver";
import { validateVehiclePolicy } from "@/lib/domain/transport-vehicle";

// PlatformSetting stores JSON. Preserve the approved expression and flags exactly.
function pattern(input: unknown): RegExp {
  if (input instanceof RegExp) return input;
  const value = z
    .strictObject({ source: z.string().min(1).max(1000), flags: z.string() })
    .parse(input);
  return new RegExp(value.source, value.flags);
}

export function parseTransportVehiclePolicy(input: unknown) {
  const raw = z.record(z.string(), z.unknown()).parse(input);
  return validateVehiclePolicy({ ...raw, registrationPattern: pattern(raw.registrationPattern) });
}

export function parseTransportDriverPolicy(input: unknown) {
  const raw = z.record(z.string(), z.unknown()).parse(input);
  return validateDriverPolicy({ ...raw, licensePattern: pattern(raw.licensePattern) });
}
