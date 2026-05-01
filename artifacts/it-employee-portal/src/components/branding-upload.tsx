import { useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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

export function BrandingUpload() {
  const { fmtDateTime } = useDateFormat();
  const { data, isLoading } = useGetBranding();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const mutation = useUpdateBranding({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetBrandingQueryKey() });
        setPreview(null);
        toast({ title: "Logo updated", description: "The new logo is now live across the portal." });
      },
      onError: (err: any) => {
        toast({
          title: "Could not update logo",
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
      mutation.mutate({ data: { logoDataUrl: dataUrl } });
    };
    reader.readAsDataURL(file);
  };

  const onClear = () => {
    setPreview(null);
    mutation.mutate({ data: { logoDataUrl: null } });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Portal Branding</CardTitle>
        <CardDescription>
          Upload a new logo for the portal. Visible to all users in the sidebar and on the public landing page.
          PNG, JPG, SVG, or WebP up to 15 MB.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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
                <Button type="button" variant="outline" onClick={onClear} disabled={mutation.isPending}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Clear
                </Button>
              )}
            </div>
            {data?.updatedAt && (
              <p className="text-xs text-muted-foreground">
                Last updated {fmtDateTime(new Date(data.updatedAt))}
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
