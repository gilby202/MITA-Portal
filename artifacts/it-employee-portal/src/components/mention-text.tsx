import { Fragment } from "react";
import { tokenizeMentions } from "@/lib/mentions";
import { cn } from "@/lib/utils";

type MentionTextProps = {
  body: string | null | undefined;
  className?: string;
};

/**
 * Render a body string as plain text with `@[Name](id)` tokens replaced by
 * styled chips that link to the mentioned user's profile (if a profile
 * route exists). Used everywhere we display a ticket comment, an
 * announcement body, or an activity-feed summary that may contain mentions.
 */
export function MentionText({ body, className }: MentionTextProps) {
  if (!body) return null;
  const parts = tokenizeMentions(body);
  return (
    <span className={cn("whitespace-pre-wrap break-words", className)}>
      {parts.map((part, i) => {
        if (part.kind === "text") return <Fragment key={i}>{part.value}</Fragment>;
        return (
          <span
            key={i}
            className="inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 text-primary font-medium text-[0.95em] mx-px align-baseline"
            data-testid={`mention-chip-${part.token.userId}`}
            title={`@${part.token.displayName}`}
          >
            @{part.token.displayName}
          </span>
        );
      })}
    </span>
  );
}
