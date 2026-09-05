import { redirect } from "next/navigation";

export default function Home() {
  // 本机默认进入岗位发现；私人看板在 /dashboard。
  redirect("/jobs");
}
