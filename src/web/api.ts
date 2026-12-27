import type {
  AuthMeResponse,
  BrandConfig,
  ChatView,
  ConversationDetail,
  ConversationFilterState,
  ConversationListResponse,
  CustomerLoginResponse,
  LoginResponse,
  Metrics,
  PilotLoadResult,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError("Cannot reach the server. Check your connection and try again.", 0, "NETWORK");
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const error =
      payload !== null && typeof payload === "object" && "error" in payload
        ? (payload as { error?: { code?: unknown; message?: unknown } }).error
        : undefined;
    const message =
      typeof error?.message === "string"
        ? error.message
        : `Request failed with status ${response.status}.`;
    const code = typeof error?.code === "string" ? error.code : `HTTP_${response.status}`;
    throw new ApiError(message, response.status, code);
  }

  return payload as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

export const api = {
  health: (): Promise<{ ok: boolean; db: string; time: string }> => request("/api/health"),
  login: (username: string, password: string): Promise<LoginResponse> =>
    request("/api/auth/login", json("POST", { username, password })),
  me: (): Promise<AuthMeResponse> => request("/api/auth/me"),
  logout: (): Promise<{ ok: boolean }> => request("/api/auth/logout", { method: "POST" }),

  customerLogin: (awb: string, phone: string): Promise<CustomerLoginResponse> =>
    request("/api/chat/login", json("POST", { awb, phone })),
  customerLogout: (): Promise<{ ok: boolean }> =>
    request("/api/chat/logout", { method: "POST" }),

  chat: (token: string): Promise<ChatView> =>
    request(`/api/chat/${encodeURIComponent(token)}`),
  sendChat: (token: string, text: string): Promise<ChatView> =>
    request(`/api/chat/${encodeURIComponent(token)}/messages`, json("POST", { text })),
  chatMe: (): Promise<ChatView> => request("/api/chat/me"),
  sendChatMe: (text: string): Promise<ChatView> =>
    request("/api/chat/me/messages", json("POST", { text })),

  metrics: (): Promise<{ metrics: Metrics; generatedAt: string }> =>
    request("/api/ops/metrics"),
  conversations: (
    filters: ConversationFilterState,
    limit: number,
    offset: number,
  ): Promise<ConversationListResponse> => {
    const params = new URLSearchParams();
    if (filters.status !== "") params.set("status", filters.status);
    if (filters.language !== "") params.set("language", filters.language);
    if (filters.action !== "") params.set("action", filters.action);
    if (filters.brand !== "") params.set("brand", filters.brand);
    if (filters.awaitingOps) params.set("awaiting_ops", "true");
    if (filters.q.trim() !== "") params.set("q", filters.q.trim());
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    return request(`/api/conversations?${params.toString()}`);
  },
  conversation: (id: string): Promise<ConversationDetail> =>
    request(`/api/conversations/${encodeURIComponent(id)}`),
  takeover: (id: string, text: string): Promise<ConversationDetail> =>
    request(`/api/conversations/${encodeURIComponent(id)}/takeover`, json("POST", { text })),
  flag: (id: string, flag: boolean): Promise<ConversationDetail> =>
    request(`/api/conversations/${encodeURIComponent(id)}/flag`, json("POST", { flag })),
  release: (id: string): Promise<ConversationDetail> =>
    request(`/api/conversations/${encodeURIComponent(id)}/release`, { method: "POST" }),

  brands: (): Promise<{ items: readonly BrandConfig[] }> => request("/api/brands"),
  saveBrand: (
    brand: string,
    input: Omit<BrandConfig, "brand">,
  ): Promise<{ brand: BrandConfig }> =>
    request(`/api/brands/${encodeURIComponent(brand)}`, json("PUT", input)),

  pilotLoad: (awb: string, tmsApiKey: string): Promise<PilotLoadResult> =>
    request("/api/pilot/load", json("POST", { awb, tms_api_key: tmsApiKey })),
};
