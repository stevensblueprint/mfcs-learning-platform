import { NextResponse } from "next/server";
import {
  authenticate,
  getAccount,
  sessionCookie,
  sessionLifetime,
  sessionToken,
  sessionView,
} from "@/lib/session";

export async function GET() {
  const account = await getAccount();
  return NextResponse.json(account ? sessionView(account) : null, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  const body =
    request.headers.get("content-type")?.split(";")[0] === "application/json"
      ? await request.json().catch(() => null)
      : null;
  if (typeof body?.username !== "string" || typeof body.password !== "string") {
    return NextResponse.json(
      { error: "Invalid sign-in request." },
      { status: 400 },
    );
  }
  const account = await authenticate(body.username, body.password);
  if (!account) {
    return NextResponse.json(
      { error: "Invalid credentials." },
      { status: 401 },
    );
  }
  const response = NextResponse.json(sessionView(account));
  response.cookies.set(sessionCookie, sessionToken(account.id), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: sessionLifetime,
  });
  return response;
}

export async function DELETE() {
  const response = new NextResponse(null, { status: 204 });
  response.cookies.delete(sessionCookie);
  return response;
}
