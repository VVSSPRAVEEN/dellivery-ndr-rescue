import { request } from "undici";

const DEFAULT_TMS_BASE = "https://d2fx6o52qv8n2b.cloudfront.net";
const MAX_GET_ATTEMPTS = 4;
const MAX_RETRY_AFTER_MS = 10_000;

interface HttpResult {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listFrom(body: unknown): readonly Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  return body.data.filter(isRecord);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(attempt: number, retryAfter: string | null): number {
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(MAX_RETRY_AFTER_MS, seconds * 1000);
    }
    const dateMs = Date.parse(retryAfter);
    if (!Number.isNaN(dateMs)) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
    }
  }
  return Math.min(2000, 250 * 2 ** attempt);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function apiGetOnce(base: string, apiKey: string, path: string): Promise<HttpResult> {
  const response = await request(`${base}${path}`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.body.text();
  let body: unknown = null;
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text) as unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      body = null;
    }
  }
  const retryAfter = response.headers["retry-after"];
  return {
    status: response.statusCode,
    body,
    retryAfter: typeof retryAfter === "string" ? retryAfter : null,
  };
}

async function apiGet(base: string, apiKey: string, path: string): Promise<HttpResult> {
  for (let attempt = 0; attempt < MAX_GET_ATTEMPTS; attempt += 1) {
    try {
      const result = await apiGetOnce(base, apiKey, path);
      if (!isRetryableStatus(result.status) || attempt === MAX_GET_ATTEMPTS - 1) {
        return result;
      }
      process.stderr.write(
        `GET ${endpointLabel(path)} returned HTTP ${result.status}; retrying (${attempt + 2}/${MAX_GET_ATTEMPTS})\n`,
      );
      await sleep(retryDelayMs(attempt, result.retryAfter));
    } catch (error) {
      if (attempt === MAX_GET_ATTEMPTS - 1) throw error;
      process.stderr.write(
        `GET ${endpointLabel(path)} failed before a response; retrying (${attempt + 2}/${MAX_GET_ATTEMPTS})\n`,
      );
      await sleep(retryDelayMs(attempt, null));
    }
  }
  throw new Error(`GET ${endpointLabel(path)} failed after ${MAX_GET_ATTEMPTS} attempts`);
}

function endpointLabel(path: string): string {
  const queryIndex = path.indexOf("?");
  return queryIndex === -1 ? path : path.slice(0, queryIndex);
}

async function main(): Promise<void> {
  const apiKey = (process.env.TMS_API_KEY ?? "").trim();
  if (apiKey === "") {
    console.error(
      "TMS smoke requires TMS_API_KEY. Optionally set SMOKE_AWB to check a specific AWB and TMS_BASE to override the sandbox URL.",
    );
    process.exitCode = 2;
    return;
  }

  const base = (process.env.TMS_BASE ?? DEFAULT_TMS_BASE).replace(/\/+$/, "");
  const requestedAwb = (process.env.SMOKE_AWB ?? "").trim();
  const ndrPath =
    requestedAwb === ""
      ? "/v1/ndr?page=1&per_page=1"
      : `/v1/ndr?awb=${encodeURIComponent(requestedAwb)}&page=1&per_page=50`;

  const ndrResult = await apiGet(base, apiKey, ndrPath);
  if (ndrResult.status < 200 || ndrResult.status >= 300) {
    throw new Error(`GET ${endpointLabel(ndrPath)} returned HTTP ${ndrResult.status}`);
  }
  const ndrItems = listFrom(ndrResult.body);
  const ndr =
    requestedAwb === ""
      ? ndrItems[0]
      : ndrItems.find(
          (item) =>
            typeof item.awb === "string" &&
            item.awb.toUpperCase() === requestedAwb.toUpperCase(),
        );
  if (ndr === undefined) {
    throw new Error(
      requestedAwb === ""
        ? "GET /v1/ndr returned no NDR rows for this API key"
        : `GET /v1/ndr found no NDR for ${requestedAwb}`,
    );
  }

  const awb = typeof ndr.awb === "string" ? ndr.awb : "";
  if (awb === "") throw new Error("NDR row is missing awb");

  const shipmentPath = `/v1/shipments/${encodeURIComponent(awb)}`;
  const shipmentResult = await apiGet(base, apiKey, shipmentPath);
  if (shipmentResult.status < 200 || shipmentResult.status >= 300) {
    throw new Error(`GET ${endpointLabel(shipmentPath)} returned HTTP ${shipmentResult.status}`);
  }
  const shipment = shipmentResult.body;
  if (
    !isRecord(shipment) ||
    typeof shipment.awb !== "string" ||
    typeof shipment.status !== "string"
  ) {
    throw new Error("GET /v1/shipments returned a malformed shipment");
  }

  let pincode: string | null = null;
  let pincodeRead: string | null = null;
  const address = isRecord(shipment.address) ? shipment.address : null;
  if (address !== null && typeof address.pincode === "string" && address.pincode !== "") {
    pincode = address.pincode;
    const pincodePath = `/v1/pincodes/${encodeURIComponent(pincode)}`;
    const pincodeResult = await apiGet(base, apiKey, pincodePath);
    if (pincodeResult.status === 404) {
      pincodeRead = "not-found";
    } else if (pincodeResult.status >= 200 && pincodeResult.status < 300) {
      const pincodeBody = isRecord(pincodeResult.body) ? pincodeResult.body : {};
      pincodeRead = `valid=${String(pincodeBody.valid)} serviceable=${String(pincodeBody.serviceable)}`;
    } else {
      throw new Error(`GET ${endpointLabel(pincodePath)} returned HTTP ${pincodeResult.status}`);
    }
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        base,
        awb: shipment.awb,
        status: shipment.status,
        pincode: pincode === null ? null : { value: pincode, result: pincodeRead },
        writesPerformed: 0,
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  process.stderr.write(`TMS smoke failed: ${message}\n`);
  process.exitCode = 1;
});
