import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";

export function useCanPermission(feature: string, action: string) {
  const { data } = useQuery<{ allowed: boolean }>({
    queryKey: ["/api/permissions/me/can", feature, action],
    queryFn: () => customFetch(`/api/permissions/me/can?feature=${feature}&action=${action}`),
    staleTime: 30_000,
  });
  return data?.allowed ?? false;
}

export function useCanPermissionState(feature: string, action: string) {
  const { data, isLoading } = useQuery<{ allowed: boolean }>({
    queryKey: ["/api/permissions/me/can", feature, action],
    queryFn: () => customFetch(`/api/permissions/me/can?feature=${feature}&action=${action}`),
    staleTime: 30_000,
  });
  return { allowed: data?.allowed ?? false, isLoading };
}
