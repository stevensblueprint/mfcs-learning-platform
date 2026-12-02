import "server-only";
import { createHash, createHmac, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { getDb } from "./db";
import type { Actor } from "./classes";

export const sessionCookie = "mfcs-session";
export const sessionLifetime = 8 * 60 * 60;

export type Account = Actor & {
  name: string;
  email: string;
  student_class_id: number | null;
};

const accountFields = "id, display_name AS name, email, role, student_class_id";

function sign(value: string) {
  const secret = process.env.MFCS_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("MFCS_SESSION_SECRET must be at least 32 characters.");
  }
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function equal(left: string, right: string) {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(left), hash(right));
}

export function sessionToken(id: number) {
  const data = `${id}.${Math.floor(Date.now() / 1000) + sessionLifetime}`;
  return `${data}.${sign(data)}`;
}

export async function getAccount(): Promise<Account | null> {
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!token) return null;
  const [id, expires, signature, extra] = token.split(".");
  if (
    extra !== undefined ||
    !/^\d{1,10}$/.test(id) ||
    Number(id) > 2_147_483_647 ||
    !/^\d+$/.test(expires) ||
    Number(expires) <= Date.now() / 1000 ||
    !signature ||
    !equal(signature, sign(`${id}.${expires}`))
  )
    return null;

  const result = await getDb().query<Account>(
    `SELECT ${accountFields} FROM users WHERE id = $1 AND account_status = 'ACTIVE'`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function authenticate(identifier: string, password: string) {
  if (identifier.length > 254 || password.length > 256) return null;

  const result = await getDb().query<Account & { username: string }>(
    `SELECT ${accountFields}, username FROM users
     WHERE account_status = 'ACTIVE' AND (username = $1 OR lower(email) = lower($1))
     ORDER BY (username = $1) DESC LIMIT 1`,
    [identifier.trim()],
  );
  const account = result.rows[0];
  const hashes = JSON.parse(
    process.env.MFCS_ACCOUNT_PASSWORD_HASHES ?? "{}",
  ) as Record<string, unknown>;
  const configured =
    account && Object.hasOwn(hashes, account.username)
      ? hashes[account.username]
      : undefined;
  const encoded =
    typeof configured === "string" &&
    /^[a-f0-9]{32}:[a-f0-9]{64}$/.test(configured)
      ? configured
      : null;
  const [salt, expected] = (
    encoded ?? `${"0".repeat(32)}:${"0".repeat(64)}`
  ).split(":");
  const actual = (await promisify(scrypt)(password, salt, 32)) as Buffer;
  return encoded && timingSafeEqual(actual, Buffer.from(expected, "hex"))
    ? account
    : null;
}

export function sessionView(account: Account) {
  return {
    name: account.name,
    email: account.email,
    role: account.role.toLowerCase(),
  };
}
