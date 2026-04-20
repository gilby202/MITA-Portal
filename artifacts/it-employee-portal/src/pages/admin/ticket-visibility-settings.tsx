import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ShieldCheck, Save } from "lucide-react";

interface TicketVisibilitySettings {
  defaultVisibility: "all" | "admins_only";
  adminCanOverride: boolean;
  managerCanSeeAll: boolean;
}

async function fetchVisibilitySettings(): Promise<TicketVisibilitySettings> {
  const res = await fetch("/api/ticket-visibility-settings", { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load visibility settings");
  return res.json();
}

async function saveVisibilitySettings(data: TicketVisibilitySettings): Promise<void> {
  const res = await fetch("/api/ticket-visibility-settings", {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error("Failed to save visibility settings");
}

export function TicketVisibilitySettingsCard() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data, isLoading } = useQuery({
    queryKey: ["/api/ticket-visibility-settings"],
    queryFn: fetchVisibilitySettings,
  });

  const [draft, setDraft] = useState<TicketVisibilitySettings>({
    defaultVisibility: "all",
    adminCanOverride: true,
    managerCanSeeAll: false,
  });

  useEffect(() => {
    if (data) setDraft(data);
  }, [data]);

  const isDirty = data ? (
    draft.defaultVisibility !== data.defaultVisibility ||
    draft.adminCanOverride !== data.adminCanOverride ||
    draft.managerCanSeeAll !== data.managerCanSeeAll
  ) : false;

  const mutation = useMutation({
    mutationFn: saveVisibilitySettings,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/ticket-visibility-settings"] });
      toast({ title: "Settings saved", description: "Ticket visibility settings updated." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to save visibility settings.", variant: "destructive" });
    },
  });

  function handleSave() {
    mutation.mutate(draft);
  }

  if (isLoading) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-muted-foreground" />
          Ticket Visibility
        </CardTitle>
        <CardDescription className="text-xs">
          Control who can see tickets by default and how role restrictions behave.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1">
          <Label className="text-xs font-medium text-gray-700 dark:text-gray-300">Default Visibility</Label>
          <p className="text-xs text-muted-foreground mb-3">
            When a ticket has no explicit role restrictions, who can see it?
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setDraft(d => ({ ...d, defaultVisibility: "all" }))}
              className={`flex-1 px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                draft.defaultVisibility === "all"
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:border-gray-300"
              }`}
            >
              All permitted users
            </button>
            <button
              type="button"
              onClick={() => setDraft(d => ({ ...d, defaultVisibility: "admins_only" }))}
              className={`flex-1 px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                draft.defaultVisibility === "admins_only"
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:border-gray-300"
              }`}
            >
              Admins only
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-gray-100 dark:border-gray-800 pt-4">
          <div>
            <Label className="text-xs font-medium">Admin Override</Label>
            <p className="text-xs text-muted-foreground mt-0.5">Admins can always view all tickets, even role-restricted ones.</p>
          </div>
          <Switch
            checked={draft.adminCanOverride}
            onCheckedChange={v => setDraft(d => ({ ...d, adminCanOverride: v }))}
          />
        </div>

        <div className="flex items-center justify-between border-t border-gray-100 dark:border-gray-800 pt-4">
          <div>
            <Label className="text-xs font-medium">Manager Can See All</Label>
            <p className="text-xs text-muted-foreground mt-0.5">Managers bypass role restrictions and can view all tickets.</p>
          </div>
          <Switch
            checked={draft.managerCanSeeAll}
            onCheckedChange={v => setDraft(d => ({ ...d, managerCanSeeAll: v }))}
          />
        </div>

        {isDirty && (
          <div className="flex justify-end pt-2 border-t border-amber-200 dark:border-amber-700">
            <Button size="sm" className="h-7 text-xs" onClick={handleSave} disabled={mutation.isPending}>
              <Save className="h-3 w-3 mr-1" />
              {mutation.isPending ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
