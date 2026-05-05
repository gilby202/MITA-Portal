import { useCallback } from "react";
import { useClerk, useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  clockOut,
  stopTicketWork,
  listTickets,
  logoutSession,
  tempLogout,
  getGetTimeClockStatusQueryKey,
} from "@workspace/api-client-react";

export function useLogout() {
  const { signOut } = useClerk();
  const { isSignedIn } = useUser();
  const qc = useQueryClient();

  return useCallback(
    async (afterSignOut?: () => void) => {
      try {
        const working = await listTickets({ view: "working" });
        await Promise.allSettled(
          (working ?? []).map((t) =>
            stopTicketWork(t.id, { notes: "Stopped on logout" })
          )
        );
      } catch {
        /* best effort */
      }

      try {
        await clockOut({ note: "Auto clock-out on logout" });
      } catch {
        /* best effort — user might not be clocked in */
      }

      try {
        await logoutSession();
      } catch {
        /* best effort — audit row is non-critical */
      }

      // Clear the portal_session cookie for temp-password logins. This is a
      // no-op for Clerk-authenticated users since they have no portal cookie.
      if (!isSignedIn) {
        try {
          await tempLogout();
        } catch {
          /* best effort */
        }
      }

      qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
      qc.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey?.[0] === "string" &&
          (q.queryKey[0] as string).startsWith("/api/tickets"),
      });

      // Clear stored selections so the next visit returns to the picker.
      let wasDemoUser = false;
      try {
        wasDemoUser = !!window.localStorage.getItem("portalDemoUserId");
        window.localStorage.removeItem("portalDemoUserId");
        // Also clear the selected company so the user is sent back to the
        // landing/company-picker on next visit instead of being silently
        // re-bound to the previous tenant.
        window.localStorage.removeItem("portalCompanyCode");
      } catch { /* ignore */ }
      qc.clear();

      // Users without a Clerk session (demo users and portal_session / temp-password
      // logins) have no Clerk token to revoke, so signOut's callback may never
      // fire. Run the post-signout navigation immediately and ask Clerk to tidy up
      // any stale state in the background.
      if (wasDemoUser || !isSignedIn) {
        afterSignOut?.();
        try { signOut(); } catch { /* no-op */ }
      } else {
        signOut(afterSignOut);
      }
    },
    [signOut, isSignedIn, qc]
  );
}
