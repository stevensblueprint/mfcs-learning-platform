import { lessonInput, lessonResponse } from "@/lib/lesson-route";
import { listLessons, saveLesson } from "@/lib/postgres-lessons";

export function GET() {
  return lessonResponse(listLessons);
}

export function POST(request: Request) {
  return lessonResponse(
    async (account) => saveLesson(account, await lessonInput(request)),
    201,
  );
}
