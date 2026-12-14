import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLocation } from "react-router";
import { resourcesQuery } from "../../api/queries";
import { localMachine } from "../../lib/host-components";
import { UnusedConnections } from "./connections";
import { EndpointsCard } from "./endpoints";
import { HostComponentsCard } from "./host-components";
import { SecretsPanel } from "./secrets";
import { TokensPanel } from "./tokens";

/**
 * How programs and outside systems reach LCM: the API tokens, the secrets
 * documents refer to by name, the addresses outside systems call, and the host
 * connections no resource uses. The host
 * components and the connections a resource uses are on that resource's page;
 * the components stay here only while no machine resource stands for the host,
 * so they never go missing.
 */
export function ApiPanel() {
  const { hash } = useLocation();
  const resources = useQuery(resourcesQuery());
  // Links from other pages point at the endpoint list.
  useEffect(() => {
    if (hash === "#inbound") document.getElementById("inbound")?.scrollIntoView?.();
  }, [hash]);
  return (
    <div className="set-stack">
      <TokensPanel />
      <SecretsPanel />
      <EndpointsCard />
      <UnusedConnections />
      {resources.isSuccess && !localMachine(resources.data) && <HostComponentsCard />}
    </div>
  );
}
