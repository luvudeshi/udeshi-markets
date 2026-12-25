"use client";

import { useApi } from "@/lib/api-context";
import { usePoll } from "@/lib/hooks";
import type { ComparisonOut, ExperimentOut } from "@/lib/types";

/** A completed experiment's first point against its last, for one metric: the backend's Welch
 * test (undefined until it is there, and for good if the backend compared no such metric). */
export function useFinding(
  experiment: ExperimentOut | undefined,
  metric: string,
): { finding: ComparisonOut | undefined; loading: boolean; error: Error | null } {
  const api = useApi();
  const ready = experiment?.status === "completed" && experiment.points > 1;
  const compared = usePoll(
    ready ? `finding:${experiment.id}` : null,
    () => api.compare(experiment?.id ?? "", 0, experiment?.id ?? "", (experiment?.points ?? 1) - 1),
    null,
  );
  return {
    finding: compared.data?.metrics.find((entry) => entry.metric === metric),
    loading: ready && compared.data === undefined && compared.error === null,
    error: compared.error,
  };
}
