import type { PaseoAgentProvider } from "@getpaseo/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";

// The app's snapshot API can return a compact wire body without expanded entries.
// The specific list APIs return decoded options on both old and new hosts.
export function useProviderCatalog(hostId: string, enabled = true) {
  const { providers } = usePaseo();
  return useQuery({
    queryKey: ["role-orchestrator", hostId, "providers"],
    enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const result = await providers.listAvailable();
      if (result.error) throw new Error(result.error);
      return result.providers.filter((entry) => entry.available);
    },
  });
}

export function useProviderModels(hostId: string, provider: PaseoAgentProvider, enabled = true) {
  const { providers } = usePaseo();
  return useQuery({
    queryKey: ["role-orchestrator", hostId, "models", provider],
    enabled: enabled && Boolean(provider),
    staleTime: 30_000,
    queryFn: async () => {
      const result = await providers.listModels(provider);
      if (result.error) throw new Error(result.error);
      return (result.models ?? []).filter((model) => model.isSelectable !== false);
    },
  });
}

export function useProviderModes(hostId: string, provider: PaseoAgentProvider, enabled: boolean) {
  const { providers } = usePaseo();
  return useQuery({
    queryKey: ["role-orchestrator", hostId, "modes", provider],
    enabled: enabled && Boolean(provider),
    staleTime: 30_000,
    queryFn: async () => {
      const result = await providers.listModes(provider);
      if (result.error) throw new Error(result.error);
      return result.modes;
    },
  });
}
