import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import {
  getGetBrandingQueryKey,
  useGetBranding,
  useUpdateBranding,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Upload, Trash2, ImageIcon } from "lucide-react";

const MAX_BYTES = 15 * 1024 * 1024;
const TITLE_MAX = 60;

export function BrandingUpload() {
  const { fmtDateTime } = useDateFormat();
  const { data, isLoading } = useGetBranding();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string>("");

  // Keep the title input in sync with whatever the server returns. We only
  // overwrite the local draft when the saved value changes, so an in-flight
  // edit isn't clobbered by an unrelated branding refetch (e.g. the user
  // typing while the logo upload's invalidation lands).
  const savedTitle = data?.portalTitle ?? "";
  useEffect(() => {
    setTitleDraft(savedTitle);
  }, [savedTitle]);

  const mutation = useUpdateBranding({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetBrandingQueryKey() });
      },
      onError: (err: any) => {
        toast({
          title: "Could not update branding",
          description: err?.message ?? "Unknown error",
          variant: "destructive",
        });
      },
    },
  });

  const currentLogo = preview ?? data?.logoDataUrl ?? null;

  const onPick = () => inputRef.current?.click();

  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Invalid file", description: "Please choose an image file (PNG, JPG, SVG, WebP).", variant: "destructive" });
      return;
    }
    if (file.size > MAX_BYTES) {
      toast({ title: "Image too large", description: "Please choose an image under 15 MB.", variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setPreview(dataUrl);
      mutation.mutate(
        { data: { logoDataUrl: dataUrl } },
        {
          onSuccess: () => {
            setPreview(null);
            toast({ title: "Logo updated", description: "The new logo is now live across the portal." });
          },
        },
      );
    };
    reader.readAsDataURL(file);
  };

  const onClearLogo = () => {
    setPreview(null);
    mutation.mutate(
      { data: { logoDataUrl: null } },
      {
        onSuccess: () => {
          toast({ title: "Logo cleared", description: "The default placeholder is now shown." });
        },
      },
    );
  };

  const titleDirty = titleDraft.trim() !== savedTitle.trim();
  const titleTooLong = titleDraft.trim().length > TITLE_MAX;

  const onSaveTitle = () => {
    if (titleTooLong) return;
    const trimmed = titleDraft.trim();
    const next = trimmed.length === 0 ? null : trimmed;
    mutation.mutate(
      { data: { portalTitle: next } },
      {
        onSuccess: () => {
          toast({
            title: next ? "Portal title updated" : "Portal title cleared",
            description: next
              ? `"${next}" now appears at the top of the sidebar.`
              : `Reset to "IT Portal".`,
          });
        },
      },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Portal Branding</CardTitle>
        <CardDescription>
          Customize the title and logo shown at the top of the portal. Visible to all users in the sidebar
          and on the public landing page.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <Label htmlFor="portal-title">Portal title</Label>
          <div className="flex items-center gap-2">
            <Input
              id="portal-title"
              data-testid="input-portal-title"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              placeholder="IT Portal"
              maxLength={TITLE_MAX + 10}
              className="max-w-md"
            />
            <Button
              type="button"
              data-testid="button-save-portal-title"
              onClick={onSaveTitle}
              disabled={mutation.isPending || !titleDirty || titleTooLong}
            >
              Save
            </Button>
          </div>
          <p className={`text-xs ${titleTooLong ? "text-destructive" : "text-muted-foreground"}`}>
            {titleTooLong
              ? `Title must be ${TITLE_MAX} characters or less (${titleDraft.trim().length}).`
              : `Up to ${TITLE_MAX} characters. Leave blank to reset to "IT Portal".`}
          </p>
        </div>

        <div className="space-y-2">
          <Label>Logo</Label>
          <div className="flex items-center gap-6">
            <div className="h-24 w-24 rounded-lg border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden">
              {isLoading ? (
                <div className="animate-pulse h-6 w-6 rounded bg-gray-200" />
              ) : currentLogo ? (
                <img src={currentLogo} alt="Logo preview" className="max-h-full max-w-full object-contain" />
              ) : (
                <ImageIcon className="h-8 w-8 text-gray-300" />
              )}
            </div>
            <div className="space-y-2">
              <input
                ref={inputRef}
                type="file"
                accept="image/png,image/jpeg,image/svg+xml,image/webp"
                className="hidden"
                onChange={(e) => onFile(e.target.files?.[0])}
              />
              <div className="flex items-center gap-2">
                <Button type="button" onClick={onPick} disabled={mutation.isPending}>
                  <Upload className="mr-2 h-4 w-4" />
                  {currentLogo ? "Replace logo" : "Upload logo"}
                </Button>
                {data?.logoDataUrl && (
                  <Button type="button" variant="outline" onClick={onClearLogo} disabled={mutation.isPending}>
                    <Trash2 className="mr-2 h-4 w-4" />
                    Clear
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">PNG, JPG, SVG, or WebP up to 15 MB.</p>
            </div>
          </div>
        </div>

        {data?.updatedAt && (
          <p className="text-xs text-muted-foreground">
            Last updated {fmtDateTime(new Date(data.updatedAt))}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
