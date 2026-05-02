import { useMemo, useState } from "react";
import { useListUsers } from "@workspace/api-client-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Camera } from "lucide-react";
import { ScreenshotsTab } from "@/components/activity-screenshots-tab";

/**
 * Admin → Screenshots tab body. Lets an admin pick any active user in their
 * company and reuses the same per-user viewer (date filter, shifts, events,
 * lightbox) the user-profile Screenshots tab renders, so the two surfaces
 * stay in lockstep without duplicating logic.
 */
export function AdminScreenshotsBrowser() {
  const { data: users = [], isLoading } = useListUsers();
  const [userId, setUserId] = useState<string>("");

  // Active users only, sorted by name. Disabled accounts can't capture
  // anymore so they'd never have new screenshots; keeping them out of the
  // picker removes noise. We still let the deeper user-profile flow surface
  // historical captures if an admin needs them.
  const options = useMemo(
    () =>
      users
        .filter((u) => u.status === "active")
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [users],
  );

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Camera className="h-4 w-4" />
            Captured screenshots
          </CardTitle>
          <CardDescription>
            Pick a team member to review their captured screenshots and
            monitoring events. Only active users are listed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-1.5 max-w-sm">
            <Label className="text-xs">Team member</Label>
            <Select value={userId} onValueChange={setUserId} disabled={isLoading}>
              <SelectTrigger data-testid="select-screenshots-user">
                <SelectValue
                  placeholder={
                    isLoading ? "Loading users…" : "Select a user…"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {options.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {u.email}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!userId && (
            <div className="rounded border border-dashed p-6 text-center text-sm text-muted-foreground">
              Select a user above to view their captured screenshots and
              monitoring events.
            </div>
          )}
        </CardContent>
      </Card>

      {/* key={userId} forces a remount when the admin switches users so the
          inner ScreenshotsTab's accumulated pagination state (extraScreens,
          extraEvents, lastPageSize counters, open lightbox) doesn't leak
          across selections — otherwise pages from User A could mix into
          User B's view and corrupt the "hasMore" gate. */}
      {userId && <ScreenshotsTab key={userId} userId={userId} />}
    </div>
  );
}
