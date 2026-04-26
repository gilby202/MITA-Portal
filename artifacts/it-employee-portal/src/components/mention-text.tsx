import { Fragment } from "react";
import { tokenizeMentions } from "@/lib/mentions";
import { cn } from "@/lib/utils";
import { UserLink } from "@/components/user-link";

type MentionTextProps = {
  body: string | null | undefined;
  className?: string;
};

/**
 * Render a body string as plain text with `@[Name](id)` tokens replaced by
 * styled chips that link to the mentioned user's public profile and show a
 * hover preview card. Used everywhere we display a ticket comment, an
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
          <UserLink
            key={i}
            userId={part.token.userId}
            name={part.token.displayName}
            variant="chip"
          >
            <span data-testid={`mention-chip-${part.token.userId}`}>@{part.token.displayName}</span>
          </UserLink>
        );
      })}
    </span>
  );
}
