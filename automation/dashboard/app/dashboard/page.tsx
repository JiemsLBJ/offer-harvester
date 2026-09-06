import { redirect } from "next/navigation";

export default function DashboardRedirect() {
  // 旧入口迁移到四入口结构：投递看板 → 投递
  redirect("/applications");
}
