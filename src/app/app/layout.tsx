import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/app/AppShell";
import { LoadingBlock } from "@/components/ui";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl p-8">
          <LoadingBlock rows={4} />
        </div>
      }
    >
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
