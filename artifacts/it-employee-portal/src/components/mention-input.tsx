import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import {
  MAX_MENTIONS_PER_POST,
  type MentionToken,
  serializeMention,
  tokenizeMentions,
} from "@/lib/mentions";

type Employee = {
  id: string;
  name: string;
  role: string;
  department?: string | null;
  avatarUrl?: string | null;
};

export type MentionInputHandle = {
  focus: () => void;
};

type MentionInputProps = {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  rows?: number;
  /** id used for label association. */
  id?: string;
  /** aria-label fallback. */
  "aria-label"?: string;
  /** data-testid passthrough. */
  "data-testid"?: string;
  /** Submit on Cmd/Ctrl+Enter when the autocomplete popover is closed. */
  onSubmit?: () => void;
};

type Trigger = {
  /** Caret-relative offset of the `@` character inside the trigger text node. */
  atOffset: number;
  /** The text node holding the `@`. */
  node: Text;
  /** What the user has typed after the `@` so far (excluding the `@` itself). */
  query: string;
};

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read-only",
};

/**
 * Walk the contenteditable subtree and serialize it to the canonical
 * `@[Name](id) ...text...` token format. Mention chips are
 * contentEditable=false spans tagged with data-mention-id / data-mention-name.
 */
function serializeRoot(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.mentionId) {
      const name = el.dataset.mentionName ?? el.textContent?.replace(/^@/, "") ?? "";
      out += serializeMention({ displayName: name, userId: el.dataset.mentionId });
      return;
    }
    if (el.tagName === "BR") {
      out += "\n";
      return;
    }
    if (el.tagName === "DIV" || el.tagName === "P") {
      // contenteditable produces <div> blocks for new lines on Enter.
      if (out.length > 0 && !out.endsWith("\n")) out += "\n";
    }
    el.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out;
}

/**
 * Build the initial DOM children for `value`, alternating text spans and
 * mention chips. Used on first render and when the parent passes a new
 * value (e.g. after submit clears the field).
 */
function renderInto(root: HTMLElement, value: string): void {
  root.innerHTML = "";
  for (const part of tokenizeMentions(value)) {
    if (part.kind === "text") {
      // Preserve newlines via real text nodes; CSS keeps them visible.
      root.appendChild(document.createTextNode(part.value));
    } else {
      root.appendChild(buildChip(part.token));
    }
  }
}

function buildChip(token: MentionToken): HTMLElement {
  const span = document.createElement("span");
  span.dataset.mentionId = token.userId;
  span.dataset.mentionName = token.displayName;
  span.contentEditable = "false";
  span.className =
    "inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 text-primary font-medium text-[0.95em] mx-px align-baseline select-none";
  span.textContent = `@${token.displayName}`;
  return span;
}

/**
 * Find the active `@` trigger relative to the current caret. Returns null
 * when the caret isn't immediately following an open `@…` query (no space,
 * no closing punctuation, max 32 chars, and the `@` isn't preceded by an
 * alphanumeric character — so emails like alex@example don't trigger).
 */
function detectTrigger(root: HTMLElement): Trigger | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return null;
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return null;
  if (!root.contains(node)) return null;
  const offset = range.startOffset;
  const text = (node as Text).data.slice(0, offset);
  const at = text.lastIndexOf("@");
  if (at < 0) return null;
  const before = at === 0 ? "" : text[at - 1];
  // Don't trigger if `@` is part of an email-style token.
  if (before && /[A-Za-z0-9_]/.test(before)) return null;
  const query = text.slice(at + 1);
  if (query.length > 32) return null;
  if (/[\s\n@]/.test(query)) return null;
  return { atOffset: at, node: node as Text, query };
}

/**
 * Insert a mention chip in place of the `@…` query the user was typing.
 * Splits the trigger text node, replaces the `@query` slice with a chip
 * followed by a space, and places the caret just after the trailing space.
 */
function insertChip(trigger: Trigger, employee: Employee, root: HTMLElement) {
  const text = trigger.node.data;
  const before = text.slice(0, trigger.atOffset);
  // Find where the query ends in the original text node — same length as
  // the captured query (caret was just after the last query char).
  const queryEnd = trigger.atOffset + 1 + trigger.query.length;
  const after = text.slice(queryEnd);

  // Replace the trigger text node with: [before text][chip][space + after]
  trigger.node.data = before;
  const chip = buildChip({ displayName: employee.name, userId: employee.id });
  const spacer = document.createTextNode(`\u00A0${after}`);
  trigger.node.after(chip, spacer);

  // Place the caret right after the leading space we just inserted.
  const sel = window.getSelection();
  if (sel) {
    const newRange = document.createRange();
    newRange.setStart(spacer, 1);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
  }
  root.focus();
}

export const MentionInput = forwardRef<MentionInputHandle, MentionInputProps>(
  function MentionInput(props, ref) {
    const {
      value,
      onChange,
      placeholder,
      disabled,
      className,
      rows = 3,
      id,
      onSubmit,
    } = props;
    const ariaLabel = props["aria-label"];
    const testId = props["data-testid"];

    const editorRef = useRef<HTMLDivElement | null>(null);
    const [trigger, setTrigger] = useState<Trigger | null>(null);
    const [activeIdx, setActiveIdx] = useState(0);

    useImperativeHandle(ref, () => ({ focus: () => editorRef.current?.focus() }), []);

    // Keep the contenteditable subtree in sync with the value prop when it
    // changes externally (e.g. parent clears after submit).
    useEffect(() => {
      const root = editorRef.current;
      if (!root) return;
      if (serializeRoot(root) !== value) renderInto(root, value);
    }, [value]);

    const { data: employees } = useQuery<Employee[]>({
      queryKey: ["/api/employees"],
      queryFn: () => customFetch<Employee[]>("/api/employees"),
      staleTime: 60_000,
    });

    const filtered = useMemo(() => {
      if (!trigger || !employees) return [] as Employee[];
      const q = trigger.query.toLowerCase();
      const list = q
        ? employees.filter((e) => e.name.toLowerCase().includes(q))
        : employees;
      return list.slice(0, 8);
    }, [trigger, employees]);

    // Reset highlight when the candidate list changes.
    useEffect(() => {
      setActiveIdx(0);
    }, [trigger?.query, filtered.length]);

    const closeTrigger = useCallback(() => setTrigger(null), []);

    const emitChange = useCallback(() => {
      const root = editorRef.current;
      if (!root) return;
      onChange(serializeRoot(root));
    }, [onChange]);

    const handleInput = useCallback(() => {
      const root = editorRef.current;
      if (!root) return;
      emitChange();
      // After the value is reported up, re-detect the trigger from the
      // current caret position.
      const next = detectTrigger(root);
      setTrigger(next);
    }, [emitChange]);

    const acceptCandidate = useCallback(
      (employee: Employee) => {
        const root = editorRef.current;
        if (!trigger || !root) return;
        const tokens = tokenizeMentions(serializeRoot(root)).filter(
          (p) => p.kind === "mention",
        );
        // Enforce the cap on the input side too so the UI doesn't allow
        // composing a body the server would reject.
        if (
          tokens.length >= MAX_MENTIONS_PER_POST &&
          !tokens.some(
            (p) => p.kind === "mention" && p.token.userId === employee.id,
          )
        ) {
          closeTrigger();
          return;
        }
        insertChip(trigger, employee, root);
        closeTrigger();
        emitChange();
      },
      [trigger, closeTrigger, emitChange],
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (trigger && filtered.length > 0) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIdx((i) => (i + 1) % filtered.length);
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
            return;
          }
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            const candidate = filtered[activeIdx] ?? filtered[0];
            if (candidate) acceptCandidate(candidate);
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            closeTrigger();
            return;
          }
        }
        if (
          (e.key === "Enter" && (e.metaKey || e.ctrlKey)) &&
          onSubmit
        ) {
          e.preventDefault();
          onSubmit();
          return;
        }
      },
      [trigger, filtered, activeIdx, acceptCandidate, closeTrigger, onSubmit],
    );

    return (
      <div className="relative">
        <div
          ref={editorRef}
          id={id}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          data-testid={testId}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            // Defer so a click on the popover can accept first.
            setTimeout(() => closeTrigger(), 120);
          }}
          data-placeholder={placeholder ?? ""}
          style={{ minHeight: `${Math.max(1, rows) * 1.5 + 0.5}rem` }}
          className={cn(
            "w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
            "empty:before:content-[attr(data-placeholder)] empty:before:text-muted-foreground",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        />
        {trigger && filtered.length > 0 && (
          <div
            data-testid="mention-popover"
            className="absolute z-30 left-2 top-full mt-1 w-64 max-h-60 overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md py-1"
          >
            {filtered.map((emp, i) => (
              <button
                key={emp.id}
                type="button"
                onMouseDown={(e) => {
                  // Prevent the editor from losing focus before we apply.
                  e.preventDefault();
                  acceptCandidate(emp);
                }}
                onMouseEnter={() => setActiveIdx(i)}
                data-testid={`mention-option-${emp.id}`}
                className={cn(
                  "w-full text-left px-3 py-1.5 text-sm flex items-center justify-between gap-3",
                  i === activeIdx
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/50",
                )}
              >
                <span className="truncate font-medium">{emp.name}</span>
                <span className="text-xs text-muted-foreground shrink-0">
                  {ROLE_LABELS[emp.role] ?? emp.role}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  },
);
