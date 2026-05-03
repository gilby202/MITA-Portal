import { Feather } from "@expo/vector-icons";
import { useAuth } from "@clerk/expo";
import { Link, useRouter } from "expo-router";
import React from "react";
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useGetSession, useLogoutSession } from "@workspace/api-client-react";

import { ScreenContainer, ScreenHeader } from "@/components/Screen";
import { useColors } from "@/hooks/useColors";

type RowProps = {
  href?: React.ComponentProps<typeof Link>["href"];
  icon: React.ComponentProps<typeof Feather>["name"];
  label: string;
  onPress?: () => void;
  destructive?: boolean;
};

function MenuRow({ href, icon, label, onPress, destructive }: RowProps) {
  const colors = useColors();
  const content = (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: colors.card, borderColor: colors.border, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Feather
        name={icon}
        size={18}
        color={destructive ? colors.destructive : colors.primary}
      />
      <Text
        style={[
          styles.rowLabel,
          { color: destructive ? colors.destructive : colors.foreground },
        ]}
      >
        {label}
      </Text>
      <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
    </Pressable>
  );

  if (href) {
    return (
      <Link href={href} asChild>
        {content}
      </Link>
    );
  }
  return content;
}

export default function MoreScreen() {
  const colors = useColors();
  const router = useRouter();
  const { signOut } = useAuth();
  const session = useGetSession();
  const logoutAudit = useLogoutSession();
  const queryClient = useQueryClient();

  const performSignOut = async () => {
    try {
      await logoutAudit.mutateAsync();
    } catch {}
    await signOut();
    queryClient.clear();
    router.replace("/(auth)/sign-in");
  };

  const confirmSignOut = () => {
    if (Platform.OS === "web") {
      if (typeof window !== "undefined" && window.confirm("Sign out?")) {
        performSignOut();
      }
      return;
    }
    Alert.alert("Sign out", "Are you sure you want to sign out?", [
      { text: "Cancel", style: "cancel" },
      { text: "Sign out", style: "destructive", onPress: performSignOut },
    ]);
  };

  const user = session.data?.user;

  return (
    <ScreenContainer>
      <ScreenHeader title="More" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View
          style={[
            styles.profileCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
            <Text style={[styles.avatarInitial, { color: colors.primaryForeground }]}>
              {(user?.name ?? "?").charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.name, { color: colors.foreground }]}>
              {user?.name ?? "Loading…"}
            </Text>
            <Text style={[styles.email, { color: colors.mutedForeground }]} numberOfLines={1}>
              {user?.email ?? ""}
            </Text>
            {user?.role ? (
              <View style={[styles.roleBadge, { backgroundColor: colors.accent }]}>
                <Text style={[styles.roleText, { color: colors.accentForeground }]}>
                  {user.role}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        <View style={styles.section}>
          <MenuRow href="/announcements" icon="bell" label="Announcements" />
          <MenuRow href="/pto" icon="calendar" label="Request time off" />
        </View>

        <View style={styles.section}>
          <MenuRow icon="log-out" label="Sign out" onPress={confirmSignOut} destructive />
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, gap: 18 },
  profileCard: {
    flexDirection: "row",
    gap: 14,
    alignItems: "center",
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
  },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  avatarInitial: { fontFamily: "Inter_700Bold", fontSize: 20 },
  name: { fontFamily: "Inter_600SemiBold", fontSize: 16 },
  email: { fontFamily: "Inter_400Regular", fontSize: 13, marginTop: 2 },
  roleBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: 6,
  },
  roleText: { fontFamily: "Inter_500Medium", fontSize: 11, textTransform: "capitalize" },
  section: { gap: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  rowLabel: { flex: 1, fontFamily: "Inter_500Medium", fontSize: 15 },
});
