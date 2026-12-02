import type { Lesson } from "./lessons";
import type { SchoolClass } from "./classes";

async function request<T>(
  path = "",
  method = "GET",
  lesson?: Lesson,
): Promise<T> {
  const fallback =
    method === "DELETE"
      ? "Could not delete lesson. Please try again."
      : "Unable to complete the lesson request.";
  const response = await fetch(`/api/lessons${path}`, {
    method,
    ...(lesson && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(lesson),
    }),
  }).catch(() => {
    throw new Error(fallback);
  });
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (typeof body?.error === "string" && body.error.trim())
      throw new Error(body.error);
    throw new Error(fallback);
  }
  return response.json();
}

export const lessonRepository = {
  list: () =>
    request<{
      lessons: Lesson[];
      classes: SchoolClass[];
      importedBrowserLessonIds: number[];
    }>(),
  importBrowserLesson: (lesson: Lesson) =>
    request<Lesson>("/import", "POST", lesson),
  create: (lesson: Lesson) => request<Lesson>("", "POST", lesson),
  save: (lesson: Lesson) => request<Lesson>(`/${lesson.id}`, "PUT", lesson),
  duplicate: (id: number) => request<Lesson>(`/${id}`, "POST"),
  remove: (id: number) => request<void>(`/${id}`, "DELETE"),
};
