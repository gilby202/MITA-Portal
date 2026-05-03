import React from "react";
import { Platform, StyleSheet, Text, View, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";

type ScreenHeaderProps = {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
};

export function ScreenHeader({ title, subtitle, right }: ScreenHeaderProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const topPad = Platform.OS === "web" ? 67 : insets.top;

  return (
    <View
      style={[
        styles.header,
        { paddingTop: topPad + 8, backgroundColor: colors.background, borderBottomColor: colors.border },
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>{subtitle}</Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}

export function ScreenContainer({
  children,
  style,
  contentInsetForTabs = true,
}: {
  children: React.ReactNode;
  style?: ViewStyle;
  contentInsetForTabs?: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bottomPad =
    Platform.OS === "web"
      ? contentInsetForTabs
        ? 84 + 16
        : 34
      : contentInsetForTabs
        ? insets.bottom + 64
        : insets.bottom;

  return (
    <View
      style={[
        { flex: 1, backgroundColor: colors.background, paddingBottom: bottomPad },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontFamily: "Inter_700Bold", fontSize: 26 },
  subtitle: { fontFamily: "Inter_400Regular", fontSize: 13, marginTop: 2 },
});
