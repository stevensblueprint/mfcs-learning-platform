import type { Session } from "./mockAuth";

let session: Session | null = null;
let revision = 0;
const listeners = new Set<() => void>();

function setSession(value: Session | null) {
  session = value;
  revision++;
  listeners.forEach((notify) => notify());
}

export function subscribeToSession(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export const getSessionSnapshot = () => session;

export async function refreshSession() {
  const current = revision;
  const response = await fetch("/api/session", { cache: "no-store" });
  if (!response.ok) return;
  const value = await response.json();
  if (revision === current) setSession(value);
}

export async function login(username: string, password: string) {
  const response = await fetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Unable to sign in.");
  const value: Session = await response.json();
  setSession(value);
  return value;
}

export async function logout() {
  const response = await fetch("/api/session", { method: "DELETE" });
  if (!response.ok) throw new Error("Could not log out. Please try again.");
  setSession(null);
}
