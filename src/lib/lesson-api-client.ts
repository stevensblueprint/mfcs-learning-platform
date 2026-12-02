import type { Lesson } from "./lessons";
import type { SchoolClass } from "./classes";

async function request<T>(
  path = "",
  method = "GET",
  lesson?: Lesson,
): Promise<T> {
  const response = await fetch(`/api/lessons${path}`, {
    method,
    ...(lesson && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(lesson),
    }),
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Unable to load lessons.");
  return body;
}

export const lessonRepository = {
  list: () => request<{ lessons: Lesson[]; classes: SchoolClass[] }>(),
  create: (lesson: Lesson) => request<Lesson>("", "POST", lesson),
  save: (lesson: Lesson) => request<Lesson>(`/${lesson.id}`, "PUT", lesson),
  duplicate: (id: number) => request<Lesson>(`/${id}`, "POST"),
  remove: (id: number) => request<void>(`/${id}`, "DELETE"),
};
