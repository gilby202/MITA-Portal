import MDEditor, { commands } from "@uiw/react-md-editor";
import { useTheme } from "./theme-provider";
import "@uiw/react-md-editor/markdown-editor.css";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useCallback, useEffect, useRef, useState } from "react";
import { useUpload } from "@workspace/object-storage-web";
import { useToast } from "@/hooks/use-toast";
import { Columns, Eye, ImageIcon, Loader2, Pencil } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type MarkdownPreviewMode = "edit" | "live" | "preview";

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  height?: number;
  id?: string;
  /**
   * Initial preview layout:
   * - "edit": editor only (default; backwards-compatible)
   * - "live": split view — editor on the left, live MarkdownView on the right
   * - "preview": preview only
   * Authors can switch modes from the toggle in the editor header at any time.
   */
  preview?: MarkdownPreviewMode;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function buildImageUrl(objectPath: string): string {
  // objectPath is returned with the "/objects/..." prefix; the storage routes
  // serve it under /api/storage. Just prepend the mount path — never re-add
  // /objects/.
  return `/api/storage${objectPath}`;
}

function altFromFile(file: File): string {
  const base = file.name?.replace(/\.[^.]+$/, "") || "image";
  return base.replace(/[\[\]\(\)]/g, " ").trim() || "image";
}

export function MarkdownEditor({ value, onChange, height = 360, id, preview = "edit" }: MarkdownEditorProps) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const { uploadFile } = useUpload();
  const [pendingUploads, setPendingUploads] = useState(0);
  // `preview` is treated as the default layout: callers pick where the
  // author starts (e.g. SOPs default to "live"), and the author can freely
  // switch via the toggle in the header. If the parent later changes the
  // `preview` prop (e.g. opens the dialog for a different SOP), we reset
  // the local mode back to that new default — author-initiated switches
  // within a single edit session are preserved because the prop itself is
  // stable for the lifetime of one dialog instance.
  const [mode, setMode] = useState<MarkdownPreviewMode>(preview);
  const lastPreviewPropRef = useRef(preview);
  useEffect(() => {
    if (lastPreviewPropRef.current !== preview) {
      lastPreviewPropRef.current = preview;
      setMode(preview);
    }
  }, [preview]);

  // Mirror the latest value/onChange in refs so paste/drop callbacks (which
  // are stable for the lifetime of the editor) always see the current text.
  const rootRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // All mutators sync valueRef immediately so subsequent async callers (and a
  // batched onChange in the same tick) always see the latest text without
  // waiting for React to re-render. Crucial when multiple images are dropped
  // or pasted at once.
  const setValue = useCallback((next: string) => {
    valueRef.current = next;
    onChangeRef.current(next);
  }, []);

  const replaceToken = useCallback(
    (needle: string, replacement: string): boolean => {
      const current = valueRef.current;
      const idx = current.indexOf(needle);
      if (idx === -1) return false;
      setValue(current.slice(0, idx) + replacement + current.slice(idx + needle.length));
      return true;
    },
    [setValue],
  );

  const startUpload = useCallback(
    async (file: File, placeholder: string, alt: string) => {
      try {
        const result = await uploadFile(file);
        if (!result?.objectPath) throw new Error("Upload failed");
        // If user deleted the placeholder mid-upload, silently drop the result.
        replaceToken(placeholder, `![${alt}](${buildImageUrl(result.objectPath)})`);
      } catch (err) {
        replaceToken(placeholder, "");
        const msg = err instanceof Error ? err.message : "Please try again.";
        toast({ title: "Image upload failed", description: msg, variant: "destructive" });
      } finally {
        setPendingUploads((n) => Math.max(0, n - 1));
      }
    },
    [replaceToken, toast, uploadFile],
  );

  const handleFiles = useCallback(
    (textarea: HTMLTextAreaElement | null, files: File[]) => {
      // Validate first; only valid images get a placeholder so we can insert
      // them in one atomic onChange call.
      const queued: { file: File; placeholder: string; alt: string }[] = [];
      const stamp = Date.now();
      for (const file of files) {
        if (!file.type.startsWith("image/")) continue;
        if (file.size > MAX_IMAGE_BYTES) {
          toast({
            title: "Image too large",
            description: `${file.name || "Image"} is over 15 MB and was skipped.`,
            variant: "destructive",
          });
          continue;
        }
        const alt = altFromFile(file);
        const token = `uploading-${stamp}-${queued.length}-${Math.random().toString(36).slice(2, 8)}`;
        queued.push({ file, alt, placeholder: `![Uploading ${alt}…](${token})` });
      }
      if (queued.length === 0) return false;

      // One atomic insert — all placeholders go in at the cursor in one step.
      const current = valueRef.current;
      const start = textarea?.selectionStart ?? current.length;
      const end = textarea?.selectionEnd ?? current.length;
      const insert = queued.map((q) => q.placeholder).join("\n");
      setValue(current.slice(0, start) + insert + current.slice(end));

      setPendingUploads((n) => n + queued.length);
      for (const { file, placeholder, alt } of queued) {
        void startUpload(file, placeholder, alt);
      }
      return true;
    },
    [setValue, startUpload, toast],
  );

  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files = items
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length === 0) return;
      e.preventDefault();
      handleFiles(e.currentTarget, files);
    },
    [handleFiles],
  );

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (images.length === 0) return;
      e.preventDefault();
      handleFiles(e.currentTarget, images);
    },
    [handleFiles],
  );

  const onDragOver = useCallback((e: React.DragEvent<HTMLTextAreaElement>) => {
    const hasImage = Array.from(e.dataTransfer?.items ?? []).some(
      (it) => it.kind === "file" && it.type.startsWith("image/"),
    );
    if (hasImage) e.preventDefault();
  }, []);

  // Preview-only mode hides the textarea, so its paste/drop handlers never
  // fire. We need to recover both flows on the preview side and append the
  // image to the end of the document (handleFiles with `textarea = null`
  // falls back to inserting at current.length), then switch back to Split
  // so the author can see the inserted markdown and the upload indicator.
  //
  // PASTE: paste events fire on the focused element. After the author
  // clicks the "Preview" toggle, focus stays on the toggle button — not on
  // the preview pane — so an element-scoped onPaste handler would silently
  // miss Ctrl+V. Use a document-level listener while mode === "preview" so
  // paste works regardless of which element inside the editor surface has
  // focus. Filter to image clipboard items only; non-image pastes (text,
  // copying a URL, etc.) are left to default browser behaviour.
  //
  // DROP: drag/drop targets the element under the cursor, so we keep
  // element-scoped handlers on the preview pane itself.
  useEffect(() => {
    if (mode !== "preview") return;
    const handler = (e: ClipboardEvent) => {
      // Scope the document-level listener to our editor surface so we
      // don't hijack image pastes that legitimately target sibling form
      // inputs in the same dialog (e.g. a Title or Description field).
      // Our root contains the toggle group AND the preview pane, so any
      // paste with focus on either still lands here.
      const root = rootRef.current;
      if (!root) return;
      const target = e.target as Node | null;
      const active = document.activeElement as Node | null;
      const insideEditor =
        (target && root.contains(target)) ||
        (active && root.contains(active));
      if (!insideEditor) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const files = items
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length === 0) return;
      e.preventDefault();
      if (handleFiles(null, files)) setMode("live");
    };
    document.addEventListener("paste", handler);
    return () => document.removeEventListener("paste", handler);
  }, [mode, handleFiles]);

  const onPreviewDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (images.length === 0) return;
      e.preventDefault();
      if (handleFiles(null, images)) setMode("live");
    },
    [handleFiles],
  );

  const onPreviewDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    const hasImage = Array.from(e.dataTransfer?.items ?? []).some(
      (it) => it.kind === "file" && it.type.startsWith("image/"),
    );
    if (hasImage) e.preventDefault();
  }, []);

  const showEditor = mode === "edit" || mode === "live";
  const showPreview = mode === "preview" || mode === "live";
  const previewOnly = mode === "preview";

  return (
    <div ref={rootRef} data-color-mode={theme} className="space-y-2">
      <div className="flex justify-end">
        <ToggleGroup
          type="single"
          value={mode}
          onValueChange={(v) => {
            // Radix emits "" when the user clicks the active item — ignore so
            // there's always exactly one mode selected.
            if (v === "edit" || v === "live" || v === "preview") setMode(v);
          }}
          size="sm"
          variant="outline"
          aria-label="Editor view"
        >
          <ToggleGroupItem value="edit" aria-label="Write only" data-testid="markdown-mode-edit">
            <Pencil className="h-3.5 w-3.5 mr-1" /> Write
          </ToggleGroupItem>
          <ToggleGroupItem value="live" aria-label="Split view" data-testid="markdown-mode-live">
            <Columns className="h-3.5 w-3.5 mr-1" /> Split
          </ToggleGroupItem>
          <ToggleGroupItem value="preview" aria-label="Preview only" data-testid="markdown-mode-preview">
            <Eye className="h-3.5 w-3.5 mr-1" /> Preview
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div
        className={
          mode === "live"
            ? "grid grid-cols-1 md:grid-cols-2 gap-3 items-start"
            : ""
        }
      >
        {showEditor && (
          <MDEditor
            value={value}
            onChange={(v) => onChange(v ?? "")}
            height={height}
            preview="edit"
            // The bundled toolbar's right-hand cluster ships its own
            // edit/live/preview toggle that drives MDEditor's built-in
            // markdown-it renderer. We replace that with our own
            // Write/Split/Preview ToggleGroup above (which uses MarkdownView
            // for true reader-fidelity), so hide the duplicate set here.
            // Keep `fullscreen` — it's still useful and unrelated.
            extraCommands={[commands.fullscreen]}
            textareaProps={{
              id,
              placeholder:
                "## Purpose\n\n## Steps\n1. ...\n\n## Notes\n\nSupports **bold**, _italics_, `code`, links, tables, and lists.",
              onPaste,
              onDrop,
              onDragOver,
            }}
          />
        )}
        {showPreview && (
          <div
            className="rounded-md border bg-background overflow-y-auto p-4"
            style={{ height }}
            data-testid="markdown-preview"
            aria-label="Live preview"
            // Paste in preview-only mode is handled at the document level
            // (see useEffect above) so it works regardless of focus. Drag/drop
            // targets the element under the cursor, so it stays element-scoped.
            onDrop={previewOnly ? onPreviewDrop : undefined}
            onDragOver={previewOnly ? onPreviewDragOver : undefined}
          >
            {value.trim() ? (
              <MarkdownView text={value} />
            ) : (
              <p className="text-xs text-muted-foreground italic">
                Live preview will appear here as you write.
              </p>
            )}
          </div>
        )}
      </div>
      {(showEditor || previewOnly) && (
        <div className="flex items-center justify-between text-xs text-muted-foreground px-0.5">
          <span className="flex items-center gap-1">
            <ImageIcon className="h-3.5 w-3.5" />
            {previewOnly
              ? "Drop or paste an image to append it and switch to Split."
              : "Drop or paste an image to embed it inline."}
          </span>
          {pendingUploads > 0 && (
            <span
              className="flex items-center gap-1 text-blue-600 dark:text-blue-400"
              data-testid="markdown-image-uploading"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Uploading {pendingUploads} image{pendingUploads === 1 ? "" : "s"}…
            </span>
          )}
        </div>
      )}
    </div>
  );
}

interface MarkdownViewProps {
  text: string;
  className?: string;
}

export function MarkdownView({ text, className }: MarkdownViewProps) {
  return (
    <div
      className={
        "prose prose-sm dark:prose-invert max-w-none " +
        "prose-headings:font-semibold prose-headings:text-gray-900 dark:prose-headings:text-gray-100 " +
        "prose-p:text-gray-700 dark:prose-p:text-gray-300 " +
        "prose-a:text-blue-600 dark:prose-a:text-blue-400 prose-a:no-underline hover:prose-a:underline " +
        "prose-code:before:content-none prose-code:after:content-none " +
        "prose-code:rounded prose-code:bg-gray-100 dark:prose-code:bg-gray-800 prose-code:px-1 prose-code:py-0.5 prose-code:text-[0.85em] prose-code:font-normal " +
        "prose-pre:bg-gray-900 prose-pre:text-gray-100 prose-pre:rounded-md " +
        "prose-img:rounded-md prose-img:border prose-img:border-gray-200 dark:prose-img:border-gray-700 prose-img:max-w-full " +
        "prose-table:text-sm prose-th:border prose-td:border prose-th:px-2 prose-th:py-1 prose-td:px-2 prose-td:py-1 prose-th:bg-gray-50 dark:prose-th:bg-gray-800/40 " +
        (className ?? "")
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer" />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
