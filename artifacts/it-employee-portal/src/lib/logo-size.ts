export type LogoSize = "small" | "medium" | "large";

export const DEFAULT_LOGO_SIZE: LogoSize = "medium";

export function normalizeLogoSize(value: unknown): LogoSize {
  return value === "small" || value === "large" ? value : DEFAULT_LOGO_SIZE;
}

const SIDEBAR_CLASSES: Record<LogoSize, string> = {
  small: "h-6 w-6",
  medium: "h-8 w-8",
  large: "h-12 w-12",
};

const HEADER_CLASSES: Record<LogoSize, string> = {
  small: "h-5 w-5",
  medium: "h-7 w-7",
  large: "h-10 w-10",
};

const HOME_CLASSES: Record<LogoSize, string> = {
  small: "h-6 w-6",
  medium: "h-8 w-8",
  large: "h-12 w-12",
};

const PREVIEW_CLASSES: Record<LogoSize, string> = {
  small: "h-16 w-16",
  medium: "h-24 w-24",
  large: "h-32 w-32",
};

export function logoSidebarClass(size: unknown): string {
  return SIDEBAR_CLASSES[normalizeLogoSize(size)];
}

export function logoHeaderClass(size: unknown): string {
  return HEADER_CLASSES[normalizeLogoSize(size)];
}

export function logoHomeClass(size: unknown): string {
  return HOME_CLASSES[normalizeLogoSize(size)];
}

export function logoPreviewClass(size: unknown): string {
  return PREVIEW_CLASSES[normalizeLogoSize(size)];
}

export const LOGO_SIZE_OPTIONS: { value: LogoSize; label: string; description: string }[] = [
  { value: "small", label: "Small", description: "Compact — best for tall logos" },
  { value: "medium", label: "Medium", description: "Default size" },
  { value: "large", label: "Large", description: "Prominent — best for wide marks" },
];
