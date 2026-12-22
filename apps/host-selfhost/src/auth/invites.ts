import { randomBytes } from "node:crypto";

import type { Client, Row } from "@libsql/client";

import { isPrivileged } from "./membership";

// ---------------------------------------------------------------------------
// Invite codes — the join mechanism for a single-tenant instance.
//
// The instance closes open signup (the `user.create` gate in better-auth.ts)
// and lets people in ONLY by redeeming a per-user, single-use code. The code is
// the bearer credential: whoever holds it can self-register (with their own
// name/email/password) and lands as a real `member` of the one org. Unlike
// Better Auth's `invitation` table, a code is NOT bound to an email — the admin
// hands out a link, not an address.
//
// Stored in a raw libSQL table managed here (CREATE TABLE IF NOT EXISTS on
// boot), the same hand-rolled-SQL pattern the org/admin seed uses against the
// shared libSQL file. It is intentionally independent of both the fumadb
// versioned schema and Better Auth's migrator.
// ---------------------------------------------------------------------------

export type InviteRole = "admin" | "member";

export interface InviteCodeRow {
  readonly id: string;
  readonly code: string;
  readonly role: InviteRole;
  readonly label: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly usedBy: string | null;
  readonly usedByEmail: string | null;
  readonly usedAt: string | null;
}

// Unambiguous alphabet (no 0/O/1/I/l) so a code is easy to read and type.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// 12 chars grouped as XXXX-XXXX-XXXX — easy to read aloud or paste.
const generateCode = (): string => {
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)]
    .map((g) => g.join(""))
    .join("-");
};

const toRow = (raw: Row): InviteCodeRow => ({
  id: String(raw.id),
  code: String(raw.code),
  role: raw.role === "admin" ? "admin" : "member",
  label: raw.label == null ? null : String(raw.label),
  createdBy: String(raw.created_by),
  createdAt: String(raw.created_at),
  expiresAt: raw.expires_at == null ? null : String(raw.expires_at),
  usedBy: raw.used_by == null ? null : String(raw.used_by),
  usedByEmail: raw.used_by_email == null ? null : String(raw.used_by_email),
  usedAt: raw.used_at == null ? null : String(raw.used_at),
});

export const ensureInviteCodeTable = async (client: Client): Promise<void> => {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS invite_code (
      id            TEXT PRIMARY KEY,
      code          TEXT NOT NULL UNIQUE,
      role          TEXT NOT NULL DEFAULT 'member',
      label         TEXT,
      created_by    TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      expires_at    TEXT,
      used_by       TEXT,
      used_by_email TEXT,
      used_at       TEXT
    )
  `);
};

export interface CreateInviteCodeInput {
  readonly createdBy: string;
  readonly role?: InviteRole;
  readonly label?: string | null;
  readonly expiresAt?: string | null;
}

export const createInviteCode = async (
  client: Client,
  input: CreateInviteCodeInput,
): Promise<InviteCodeRow> => {
  const row: InviteCodeRow = {
    id: randomBytes(16).toString("hex"),
    code: generateCode(),
    role: input.role ?? "member",
    label: input.label ?? null,
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
    expiresAt: input.expiresAt ?? null,
    usedBy: null,
    usedByEmail: null,
    usedAt: null,
  };
  await client.execute({
    sql: `INSERT INTO invite_code (id, code, role, label, created_by, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [row.id, row.code, row.role, row.label, row.createdBy, row.createdAt, row.expiresAt],
  });
  return row;
};

// Newest first; the admin page renders pending + used together.
export const listInviteCodes = async (client: Client): Promise<readonly InviteCodeRow[]> => {
  const result = await client.execute("SELECT * FROM invite_code ORDER BY created_at DESC");
  return result.rows.map(toRow);
};

// Revoke = delete a pending (unused) code. Used codes are kept as an audit row
// (their membership already exists); deleting one would not remove the member.
export const revokeInviteCode = async (client: Client, id: string): Promise<void> => {
  await client.execute({
    sql: "DELETE FROM invite_code WHERE id = ? AND used_at IS NULL",
    args: [id],
  });
};

// A code is redeemable when it exists, is unused, is unexpired, and whoever made
// it is still an owner or admin.
export const findRedeemableCode = async (
  client: Client,
  organizationId: string,
  code: string,
): Promise<InviteCodeRow | null> => {
  const result = await client.execute({
    sql: "SELECT * FROM invite_code WHERE code = ? AND used_at IS NULL",
    args: [code.trim().toUpperCase()],
  });
  const raw = result.rows[0];
  if (!raw) return null;
  const row = toRow(raw);
  if (row.expiresAt && Date.parse(row.expiresAt) < Date.now()) return null;
  const creator = await client.execute({
    sql: `SELECT role FROM member WHERE "userId" = ? AND "organizationId" = ?`,
    args: [row.createdBy, organizationId],
  });
  return creator.rows.some((member) => isPrivileged(String(member.role))) ? row : null;
};

// ---------------------------------------------------------------------------
// Joining. Each of these decides and writes in ONE transaction, so its answer
// still holds when it writes.
// ---------------------------------------------------------------------------

// Better Auth stores roles as a comma-separated list.
const PRIVILEGED_ROLE_SQL = `(',' || REPLACE(creator.role, ' ', '') || ',' LIKE '%,owner,%'
  OR ',' || REPLACE(creator.role, ' ', '') || ',' LIKE '%,admin,%')`;

const newId = (): string => randomBytes(16).toString("hex");

/** Make `userId` the owner if, and only if, the organization has no members. */
export const claimUnownedOrganization = async (
  client: Client,
  organizationId: string,
  userId: string,
): Promise<boolean> => {
  const result = await client.execute({
    sql: `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
          SELECT ?, ?, ?, 'owner', ?
          WHERE NOT EXISTS (SELECT 1 FROM member WHERE "organizationId" = ?)`,
    args: [newId(), organizationId, userId, new Date().toISOString(), organizationId],
  });
  return result.rowsAffected > 0;
};

/**
 * Use up a code and add its member together, or do neither. The code must still
 * be redeemable at this moment, whatever an earlier check said.
 */
export const redeemInviteCode = async (
  client: Client,
  organizationId: string,
  code: string,
  by: { usedBy: string; usedByEmail: string },
): Promise<boolean> => {
  const now = new Date().toISOString();
  const normalized = code.trim().toUpperCase();
  const [, added] = await client.batch(
    [
      {
        sql: `UPDATE invite_code SET used_by = ?, used_by_email = ?, used_at = ?
              WHERE code = ? AND used_at IS NULL
                AND (expires_at IS NULL OR expires_at > ?)
                AND EXISTS (SELECT 1 FROM member creator
                            WHERE creator."userId" = invite_code.created_by
                              AND creator."organizationId" = ? AND ${PRIVILEGED_ROLE_SQL})`,
        args: [by.usedBy, by.usedByEmail, now, normalized, now, organizationId],
      },
      {
        // Matches only the row the statement above just claimed for this user.
        sql: `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
              SELECT ?, ?, ?, CASE role WHEN 'admin' THEN 'admin' ELSE 'member' END, ?
              FROM invite_code WHERE code = ? AND used_by = ? AND used_at = ?`,
        args: [newId(), organizationId, by.usedBy, now, normalized, by.usedBy, now],
      },
    ],
    "write",
  );
  return (added?.rowsAffected ?? 0) > 0;
};

/**
 * One membership per user, enforced by the database. Where duplicates exist, keep
 * the most privileged: that is the access they have today.
 */
export const ensureOneMembershipPerUser = async (client: Client): Promise<void> => {
  await client.batch(
    [
      `DELETE FROM member WHERE id NOT IN (
         SELECT id FROM (
           SELECT creator.id AS id, ROW_NUMBER() OVER (
             PARTITION BY creator."userId", creator."organizationId"
             ORDER BY ',' || REPLACE(creator.role, ' ', '') || ',' LIKE '%,owner,%' DESC,
                      ${PRIVILEGED_ROLE_SQL} DESC, creator."createdAt", creator.id
           ) AS position FROM member creator
         ) WHERE position = 1
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS member_user_organization_unique
         ON member ("userId", "organizationId")`,
    ],
    "write",
  );
};
