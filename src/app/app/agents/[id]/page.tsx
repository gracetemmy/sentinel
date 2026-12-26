import { Suspense } from "react";
import { AgentDetailPage } from "@/components/app/AgentDetail";
import { LoadingBlock } from "@/components/ui";

export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock rows={5} />}>
      <AgentDetailPage />
    </Suspense>
  );
}
