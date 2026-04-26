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
  children?: ReactNode;
  variant?: "text" | "chip";
};

/**
 * Wraps any user reference in a clickable link to /users/:userId with a
 * hover card preview. Used everywhere a user name/avatar appears so the
 * viewer can drill into the user's public profile.
 */
export function UserLink({
  userId,
  name,
  avatarUrl,
  className,
  showAvatar = false,
  avatarSize = "sm",
  children,
  variant = "text",
}: UserLinkProps) {
  if (!userId) {
    return (
      <span className={className}>{children ?? name}</span>
    );
  }
  const baseClass =
    variant === "chip"
      ? "inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 text-primary font-medium text-[0.95em] mx-px align-baseline hover:bg-primary/20 transition-colors"
      : "inline-flex items-center gap-2 hover:underline text-foreground";
  return (
    <HoverCard openDelay={250} closeDelay={150}>
      <HoverCardTrigger asChild>
        <Link
          href={`/users/${userId}`}
          className={cn(baseClass, className)}
          data-testid={`user-link-${userId}`}
        >
          {showAvatar && <UserAvatar name={name} avatarUrl={avatarUrl ?? null} size={avatarSize} />}
          {children ?? name}
        </Link>
      </HoverCardTrigger>
      <UserHoverCardBody userId={userId} />
    </HoverCard>
  );
}
