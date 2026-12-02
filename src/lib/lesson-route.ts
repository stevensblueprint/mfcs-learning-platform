import "server-only";
import { getAccount, type Account } from "./session";
import { LessonError } from "./postgres-lessons";
import { isLesson } from "./lesson-schema";

export async function lessonResponse(
  action: (account: Account) => Promise<unknown>,
  status = 200,
) {
  try {
    const account = await getAccount();
    if (!account) throw new LessonError(401, "Log in to access lessons.");
    const result = await action(account);
    return status === 204
      ? new Response(null, { status })
      : Response.json(result, {
          status,
          headers: { "Cache-Control": "private, no-store" },
        });
  } catch (error) {
    if (error instanceof LessonError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Lesson request failed:", error);
    return Response.json(
      { error: "Unable to complete the lesson request." },
      { status: 500 },
    );
  }
}

export async function lessonInput(request: Request, id?: number) {
  const body: unknown = await request.json().catch(() => null);
  if (!isLesson(body) || (id !== undefined && body.id !== id)) {
    throw new LessonError(400, "Invalid lesson data.");
  }
  return body;
}
