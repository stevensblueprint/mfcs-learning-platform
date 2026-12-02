import { lessonInput, lessonResponse } from "@/lib/lesson-route";
import {
  deleteLesson,
  duplicateLesson,
  LessonError,
  saveLesson,
} from "@/lib/postgres-lessons";

type Context = { params: Promise<{ id: string }> };

async function lessonId(context: Context) {
  const { id } = await context.params;
  if (!/^\d{1,10}$/.test(id) || Number(id) < 1 || Number(id) > 2_147_483_647) {
    throw new LessonError(404, "Lesson could not be found.");
  }
  return Number(id);
}

export function PUT(request: Request, context: Context) {
  return lessonResponse(async (account) => {
    const id = await lessonId(context);
    return saveLesson(account, await lessonInput(request, id), id);
  });
}

export function POST(_request: Request, context: Context) {
  return lessonResponse(
    async (account) => duplicateLesson(account, await lessonId(context)),
    201,
  );
}

export function DELETE(_request: Request, context: Context) {
  return lessonResponse(
    async (account) => deleteLesson(account, await lessonId(context)),
    204,
  );
}
