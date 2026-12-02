import { redirect } from "next/navigation";
import LessonWorkspace from "@/components/LessonWorkspace";
import { getAccount } from "@/lib/session";

export default async function Lessons() {
  const account = await getAccount();
  if (!account) redirect("/login");
  return (
    <LessonWorkspace
      student={account.role === "STUDENT"}
      teacherId={account.role === "TEACHER" ? account.id : undefined}
    />
  );
}
