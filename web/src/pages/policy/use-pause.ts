import { useMutation, useQueryClient } from "@tanstack/react-query";
import { client, unwrap } from "../../api/client";
import { qk } from "../../api/queries";
import { useToast } from "../../components/toast";
import { s } from "../../strings";

/** Pauses or resumes a deployed policy; the result is a toast and refreshed policy data. */
export function usePolicyPause() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ name, paused }: { name: string; paused: boolean }) =>
      unwrap(client.POST(paused ? "/policies/{p}/resume" : "/policies/{p}/pause", { params: { path: { p: name } } })),
    onSuccess: (_data, { name, paused }) => {
      toast.success(paused ? s.policies.row.resumed(name) : s.policies.row.paused(name));
      void qc.invalidateQueries({ queryKey: qk.policies() });
      void qc.invalidateQueries({ queryKey: qk.policy(name) });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : s.common.unknownError),
  });
}
