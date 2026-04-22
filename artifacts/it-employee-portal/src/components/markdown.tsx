import MDEditor from "@uiw/react-md-editor";
import { useTheme } from "./theme-provider";
import "@uiw/react-md-editor/markdown-editor.css";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  height?: number;
  id?: string;
}

export function MarkdownEditor({ value, onChange, height = 360, id }: MarkdownEditorProps) {
  const { theme } = useTheme();
  return (
    <div data-color-mode={theme}>
      <MDEditor
        value={value}
        onChange={(v) => onChange(v ?? "")}
        height={height}
        preview="edit"
        textareaProps={{
          id,
          placeholder:
            "## Purpose\n\n## Steps\n1. ...\n\n## Notes\n\nSupports **bold**, _italics_, `code`, links, tables, and lists.",
        }}
      />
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
