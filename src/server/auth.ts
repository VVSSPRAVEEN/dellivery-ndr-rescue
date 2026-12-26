import type { FastifyReply, FastifyRequest } from "fastify";
import "@fastify/cookie";
import type { OpsCapability, OpsRole } from "../shared/domain.js";
import { ROLE_LABELS, capabilitiesForRole, isOpsRole } from "../shared/domain.js";
import type { AppConfig, OpsAccountConfig } from "./config.js";
import { createSessionToken, safeEqual, verifySessionToken } from "./crypto.js";

export const OPS_SESSION_COOKIE = "ndr_ops_session";

export interface OpsUser {
  readonly username: string;
  readonly displayName: string;
  readonly role: OpsRole;
  readonly roleLabel: string;
  readonly capabilities: readonly OpsCapability[];
}

declare module "fastify" {
  interface FastifyRequest {
    opsUser: OpsUser | null;
  }
}

function userFromAccount(account: OpsAccountConfig): OpsUser {
  return {
    username: account.username,
    displayName: account.displayName,
    role: account.role,
    roleLabel: ROLE_LABELS[account.role],
    capabilities: capabilitiesForRole(account.role),
  };
}

function findAccount(config: AppConfig, username: string): OpsAccountConfig | undefined {
  const normalized = username.trim().toLowerCase();
  return config.opsAccounts.find((account) => account.username === normalized);
}

export function authenticateOps(
  config: AppConfig,
  username: string,
  password: string,
): OpsUser | null {
  const account = findAccount(config, username);
  const expected = account?.password ?? "invalid-console-account-placeholder";
  const matches = safeEqual(password, expected);
  if (account === undefined || !matches) return null;
  return userFromAccount(account);
}

export function issueOpsSession(config: AppConfig, reply: FastifyReply, user: OpsUser): void {
  const ttlSeconds = config.opsSessionHours * 60 * 60;
  const token = createSessionToken(
    config.sessionSecret,
    { sub: user.username, role: user.role, name: user.displayName },
    ttlSeconds * 1000,
  );
  reply.setCookie(OPS_SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    maxAge: ttlSeconds,
  });
}

export function clearOpsSession(config: AppConfig, reply: FastifyReply): void {
  reply.clearCookie(OPS_SESSION_COOKIE, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
  });
}

export function getOpsSession(
  config: AppConfig,
  cookies: Readonly<Record<string, string | undefined>>,
): OpsUser | null {
  const token = cookies[OPS_SESSION_COOKIE];
  if (token === undefined || token === "") return null;
  const claims = verifySessionToken(token, config.sessionSecret);
  if (claims === null || !isOpsRole(claims.role)) return null;
  const account = findAccount(config, claims.sub);
  if (account === undefined || account.role !== claims.role) return null;
  return userFromAccount(account);
}

export function hasCapability(user: OpsUser, capability: OpsCapability): boolean {
  return user.capabilities.includes(capability);
}

export function auditEvent(
  request: FastifyRequest,
  action: string,
  resource: string,
  detail: Readonly<Record<string, unknown>> = {},
): void {
  const user = request.opsUser;
  request.log.info(
    {
      audit: true,
      actor: user?.username ?? "anonymous",
      role: user?.role ?? "anonymous",
      action,
      resource,
      ...detail,
    },
    "audit",
  );
}
