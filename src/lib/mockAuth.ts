export type Role = "student" | "teacher" | "admin";

export interface Session {
  name: string;
  email: string;
  role: Role;
}

// Recovery still displays the demo confirmation and sends no email.
export function requestPasswordReset(
  identifier: string,
): { email: string } | null {
  const value = identifier.trim();
  const email = "admin@mfcs.test";
  return value === "admin" || value.toLowerCase() === email ? { email } : null;
}
