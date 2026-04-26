import { type ReactNode } from "react";
import { Link } from "wouter";
import { HoverCard, HoverCardTrigger } from "@/components/ui/hover-card";
import { UserHoverCardBody } from "@/components/user-hover-card";
import { UserAvatar } from "@/components/user-avatar";
import { cn } from "@/lib/utils";

type UserLinkProps = {
  userId: string | null | undefined;
  name: string;
  avatarUrl?: string | null;
  className?: string;
  showAvatar?: boolean;
  avatarSize?: "xs" | "sm" | "md" | "lg" | "xl";
  /** When true, hide the name label and render only the avatar inside the link. */
  avatarOnly?: boolean;
  /** Forwarded to the inner UserAvatar fallback color (for status-tinted avatars). */
  avatarColorClass?: string;
  children?: ReactNode;
  variant?: "text" | "chip";
  testIdSuffix?: string;
};

/**
 * Wraps any user reference (avatar, name, or both) in a clickable link to
 * /users/:userId with a hover card preview. Used everywhere a user name or
 * avatar appears so the viewer can drill into the user's public profile.
 *
 * - `showAvatar` renders the avatar to the left of the label.
 * - `avatarOnly` renders only the avatar (no label) — useful when an avatar
 *   sits visually separate from the name (e.g. comment thread, list rows).
 */
export function UserLink({
  userId,
  name,
  avatarUrl,
  className,
  showAvatar = false,
  avatarSize = "sm",
  avatarOnly = false,
  avatarColorClass,
  children,
  variant = "text",
  testIdSuffix,
}: UserLinkProps) {
  if (!userId) {
    if (avatarOnly) {
      return <UserAvatar name={name} avatarUrl={avatarUrl ?? null} size={avatarSize} colorClass={avatarColorClass} />;
    }
    return <span className={className}>{children ?? name}</span>;
  }
  const baseClass = avatarOnly
    ? "inline-flex shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    : variant === "chip"
      ? "inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 text-primary font-medium text-[0.95em] mx-px align-baseline hover:bg-primary/20 transition-colors"
      : "inline-flex items-center gap-2 hover:underline text-foreground";
  return (
    <HoverCard openDelay={250} closeDelay={150}>
      <HoverCardTrigger asChild>
        <Link
          href={`/users/${userId}`}
          className={cn(baseClass, className)}
          data-testid={`user-link-${testIdSuffix ?? userId}`}
          aria-label={avatarOnly ? `Open profile of ${name}` : undefined}
        >
          {avatarOnly ? (
            <UserAvatar name={name} avatarUrl={avatarUrl ?? null} size={avatarSize} colorClass={avatarColorClass} />
          ) : (
            <>
              {showAvatar && <UserAvatar name={name} avatarUrl={avatarUrl ?? null} size={avatarSize} colorClass={avatarColorClass} />}
              {children ?? name}
            </>
          )}
        </Link>
      </HoverCardTrigger>
      <UserHoverCardBody userId={userId} />
    </HoverCard>
  );
}
