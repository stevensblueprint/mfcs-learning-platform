import { lessonInput, lessonResponse } from "@/lib/lesson-route";
import { importBrowserLesson } from "@/lib/postgres-lessons";

export function POST(request: Request) {
  return lessonResponse(
    async (account) => importBrowserLesson(account, await lessonInput(request)),
    201,
  );
}
