import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  useClockIn,
  useClockOut,
  useGetDashboard,
  useGetSession,
  useGetTimeClockStatus,
  useListAnnouncements,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";

import { ScreenContainer, ScreenHeader } from "@/components/Screen";
import { useColors } from "@/hooks/useColors";

function extractErrorMessage(e: unknown): string {
  const errObj = e as { data?: { message?: string }; message?: string };
  return errObj?.data?.message ?? errObj?.message ?? "Something went wrong.";
}

function showError(title: string, message: string) {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined") window.alert(`${title}\n\n${message}`);
    return;
  }
  Alert.alert(title, message);
}

function formatElapsed(fromIso: string | null | undefined, now: number): string {
  if (!fromIso) return "0:00:00";
  const start = new Date(fromIso).getTime();
  if (Number.isNaN(start)) return "0:00:00";
  const total = Math.max(0, Math.floor((now - start) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export default function HomeScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const session = useGetSession();
  const dashboard = useGetDashboard();
  const status = useGetTimeClockStatus({ query: { refetchInterval: 30_000 } });
  const announcements = useListAnnouncements();

  const clockIn = useClockIn();
  const clockOut = useClockOut();

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!status.data?.isClockedIn) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [status.data?.isClockedIn]);

  const elapsed = useMemo(
    () => formatElapsed(status.data?.clockedInAt, now),
    [status.data?.clockedInAt, now],
  );

  const onToggle = async () => {
    if (clockIn.isPending || clockOut.isPending) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      if (status.data?.isClockedIn) {
        await clockOut.mutateAsync({ data: {} });
      } else {
        await clockIn.mutateAsync({ data: {} });
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/time-clock/status"] });
      status.refetch();
    } catch (e) {
      showError(
        status.data?.isClockedIn ? "Couldn't clock out" : "Couldn't clock in",
        extractErrorMessage(e),
      );
    }
  };

  const onRefresh = async () => {
    await Promise.all([
      session.refetch(),
      dashboard.refetch(),
      status.refetch(),
      announcements.refetch(),
    ]);
  };

  const userName = session.data?.user?.name?.split(" ")[0] ?? "there";
  const userRole = session.data?.user?.role;
  const todayHours = (status.data?.todayHours ?? 0).toFixed(2);
  const weekHours = (status.data?.weekHours ?? 0).toFixed(2);
  const isClockedIn = status.data?.isClockedIn ?? false;
  const pinned = (announcements.data ?? []).filter((a) => a.pinned && !a.archived).slice(0, 2);

  return (
    <ScreenContainer>
      <ScreenHeader
        title={`Hi, ${userName}`}
        subtitle={
          (userRole ? `${userRole} · ` : "") +
          (isClockedIn ? "On the clock" : "Clocked out")
        }
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={status.isFetching} onRefresh={onRefresh} />}
      >
        <View
          style={[
            styles.clockCard,
            {
              backgroundColor: isClockedIn ? colors.primary : colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.clockLabel,
              { color: isClockedIn ? colors.primaryForeground : colors.mutedForeground },
            ]}
          >
            {isClockedIn ? "Current shift" : "Ready to start"}
          </Text>
          <Text
            style={[
              styles.clockTime,
              { color: isClockedIn ? colors.primaryForeground : colors.foreground },
            ]}
          >
            {isClockedIn ? elapsed : "—"}
          </Text>

          <Pressable
            onPress={onToggle}
            disabled={status.isLoading || clockIn.isPending || clockOut.isPending}
            style={({ pressed }) => [
              styles.clockButton,
              {
                backgroundColor: isClockedIn ? colors.card : colors.primary,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            {clockIn.isPending || clockOut.isPending ? (
              <ActivityIndicator color={isClockedIn ? colors.primary : colors.primaryForeground} />
            ) : (
              <>
                <Feather
                  name={isClockedIn ? "stop-circle" : "play-circle"}
                  size={20}
                  color={isClockedIn ? colors.primary : colors.primaryForeground}
                />
                <Text
                  style={[
                    styles.clockButtonText,
                    { color: isClockedIn ? colors.primary : colors.primaryForeground },
                  ]}
                >
                  {isClockedIn ? "Clock out" : "Clock in"}
                </Text>
              </>
            )}
          </Pressable>
        </View>

        <View style={styles.statsRow}>
          <View style={[styles.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>Today</Text>
            <Text style={[styles.statValue, { color: colors.foreground }]}>{todayHours}h</Text>
          </View>
          <View style={[styles.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>This week</Text>
            <Text style={[styles.statValue, { color: colors.foreground }]}>{weekHours}h</Text>
          </View>
        </View>

        {pinned.length > 0 ? (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Pinned</Text>
            {pinned.map((a) => (
              <View
                key={a.id}
                style={[styles.announceCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Feather name="bookmark" size={14} color={colors.primary} />
                  <Text style={[styles.announceTitle, { color: colors.foreground }]} numberOfLines={1}>
                    {a.title}
                  </Text>
                </View>
                <Text
                  style={[styles.announceBody, { color: colors.mutedForeground }]}
                  numberOfLines={3}
                >
                  {a.body}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, gap: 18 },
  clockCard: {
    borderRadius: 18,
    padding: 22,
    borderWidth: 1,
    alignItems: "center",
    gap: 8,
  },
  clockLabel: { fontFamily: "Inter_500Medium", fontSize: 12, textTransform: "uppercase", letterSpacing: 1 },
  clockTime: {
    fontFamily: "Inter_700Bold",
    fontSize: 48,
    fontVariant: ["tabular-nums"],
    marginVertical: 4,
  },
  clockButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 999,
    marginTop: 6,
  },
  clockButtonText: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
  statsRow: { flexDirection: "row", gap: 12 },
  statCard: { flex: 1, borderWidth: 1, borderRadius: 14, padding: 16 },
  statLabel: { fontFamily: "Inter_500Medium", fontSize: 12, marginBottom: 6 },
  statValue: { fontFamily: "Inter_700Bold", fontSize: 22 },
  section: { gap: 8 },
  sectionTitle: { fontFamily: "Inter_600SemiBold", fontSize: 16, marginBottom: 4 },
  announceCard: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 6 },
  announceTitle: { fontFamily: "Inter_600SemiBold", fontSize: 15, flex: 1 },
  announceBody: { fontFamily: "Inter_400Regular", fontSize: 13, lineHeight: 18 },
});
