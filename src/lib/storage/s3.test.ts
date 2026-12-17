import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

import { S3Client } from "@aws-sdk/client-s3";

void mock.module("server-only", () => ({}));

const key = "transport-evidence/booking_1/trip_1/driver_1/pickup/test.png";
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const environmentKeys = ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;
let savedEnvironment: Record<string, string | undefined>;
let sendSpy: ReturnType<typeof spyOn<S3Client, "send">>;
const send = mock<(...args: unknown[]) => Promise<unknown>>(() =>
  Promise.reject(new Error("Unexpected storage request")),
);

async function expectFailure(operation: Promise<unknown>, message: string) {
  let failure: unknown;
  try {
    await operation;
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain(message);
}

async function loadStorage() {
  // A fresh module keeps the configuration cache isolated from other storage consumers.
  const modulePath = `./s3.ts?storage-verifier-test=${crypto.randomUUID()}`;
  return (await import(modulePath)) as typeof import("./s3");
}

function validHead() {
  return {
    ContentLength: 8,
    ContentType: "image/png",
    ETag: '"verified-etag"',
    VersionId: "verified-version",
  };
}

beforeEach(() => {
  savedEnvironment = Object.fromEntries(environmentKeys.map((name) => [name, process.env[name]]));
  process.env.S3_BUCKET = "unit-test-bucket";
  process.env.S3_ACCESS_KEY_ID = "unit-test-key";
  process.env.S3_SECRET_ACCESS_KEY = "unit-test-secret";
  send.mockReset();
  sendSpy = spyOn(S3Client.prototype, "send").mockImplementation(send as S3Client["send"]);
});

afterEach(() => {
  sendSpy.mockRestore();
  for (const name of environmentKeys) {
    if (savedEnvironment[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnvironment[name];
  }
});

describe("trusted stored object validation", () => {
  it("fails closed when storage is not configured", async () => {
    delete process.env.S3_BUCKET;
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8),
      "Object storage is not configured.",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects a missing object without reading its body", async () => {
    send.mockRejectedValueOnce(new Error("NoSuchKey"));
    const { validateStoredObject } = await loadStorage();
    await expectFailure(validateStoredObject(key, "image/png", 100, 8), "NoSuchKey");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("rejects mismatched size metadata", async () => {
    send.mockResolvedValueOnce({ ...validHead(), ContentLength: 9 });
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8),
      "Uploaded file size is invalid.",
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("rejects mismatched content type metadata", async () => {
    send.mockResolvedValueOnce({ ...validHead(), ContentType: "application/pdf" });
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8),
      "Uploaded content type does not match.",
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("binds body validation to the HEAD object version and forwards cancellation", async () => {
    send.mockResolvedValueOnce(validHead());
    send.mockResolvedValueOnce({ Body: { transformToByteArray: async () => png } });
    const signal = new AbortController().signal;
    const { validateStoredObject } = await loadStorage();
    expect(await validateStoredObject(key, "image/png", 100, 8, signal)).toEqual({
      sizeBytes: 8,
      contentType: "image/png",
      etag: '"verified-etag"',
      versionId: "verified-version",
    });
    expect(send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ input: { Bucket: "unit-test-bucket", Key: key } }),
      { abortSignal: signal },
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        input: {
          Bucket: "unit-test-bucket",
          Key: key,
          Range: "bytes=0-15",
          IfMatch: '"verified-etag"',
          VersionId: "verified-version",
        },
      }),
      { abortSignal: signal },
    );
  });

  it("rejects an object changed between HEAD and GET", async () => {
    send.mockResolvedValueOnce(validHead());
    send.mockRejectedValueOnce(new Error("PreconditionFailed"));
    const { validateStoredObject } = await loadStorage();
    await expectFailure(validateStoredObject(key, "image/png", 100, 8), "PreconditionFailed");
  });

  it("rejects content with incorrect magic bytes", async () => {
    send.mockResolvedValueOnce(validHead());
    send.mockResolvedValueOnce({ Body: { transformToByteArray: async () => new Uint8Array(8) } });
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8),
      "Uploaded file contents do not match the declared type.",
    );
  });

  it("rejects an already aborted verification without contacting storage", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Verifier timeout"));
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8, controller.signal),
      "Verifier timeout",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects cancellation during body validation even if the body resolves", async () => {
    const controller = new AbortController();
    send.mockResolvedValueOnce(validHead());
    send.mockResolvedValueOnce({
      Body: {
        transformToByteArray: async () => {
          controller.abort(new Error("Verifier timeout"));
          return png;
        },
      },
    });
    const { validateStoredObject } = await loadStorage();
    await expectFailure(
      validateStoredObject(key, "image/png", 100, 8, controller.signal),
      "Verifier timeout",
    );
  });
});
