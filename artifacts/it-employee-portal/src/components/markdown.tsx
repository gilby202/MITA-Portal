import MDEditor from "@uiw/react-md-editor";
import { useTheme } from "./theme-provider";
import "@uiw/react-md-editor/markdown-editor.css";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useCallback, useRef, useState } from "react";
import { useUpload } from "@workspace/object-storage-web";
import { useToast } from "@/hooks/use-toast";
import { ImageIcon, Loader2 } from "lucide-react";

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  height?: number;
  id?: string;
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

export function MarkdownEditor({ value, onChange, height = 360, id }: MarkdownEditorProps) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const { uploadFile } = useUpload();
  const [pendingUploads, setPendingUploads] = useState(0);

  // Mirror the latest value/onChange in refs so paste/drop callbacks (which
  // are stable for the lifetime of the editor) always see the current text.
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

  return (
    <div data-color-mode={theme} className="space-y-1">
      <MDEditor
        value={value}
        onChange={(v) => onChange(v ?? "")}
        height={height}
        preview="edit"
        textareaProps={{
          id,
          placeholder:
            "## Purpose\n\n## Steps\n1. ...\n\n## Notes\n\nSupports **bold**, _italics_, `code`, links, tables, and lists.",
          onPaste,
          onDrop,
          onDragOver,
        }}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground px-0.5">
        <span className="flex items-center gap-1">
          <ImageIcon className="h-3.5 w-3.5" />
          Drop or paste an image to embed it inline.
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
