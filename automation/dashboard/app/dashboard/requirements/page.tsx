import { redirect } from "next/navigation";

export default function RequirementsRedirect() {
  redirect("/me/preferences");
}
