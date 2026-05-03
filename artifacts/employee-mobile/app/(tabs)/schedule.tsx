import { Feather } from "@expo/vector-icons";
import React from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useGetMySchedule } from "@workspace/api-client-react";

import { ScreenContainer, ScreenHeader } from "@/components/Screen";
import { useColors } from "@/hooks/useColors";

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatTime(t: string): string {
  if (!t) return "";
  const [h, m] = t.split(":");
  const hour = Number(h);
  if (Number.isNaN(hour)) return t;
  const ampm = hour >= 12 ? "PM" : "AM";
  const h12 = ((hour + 11) % 12) + 1;
  return `${h12}:${m ?? "00"} ${ampm}`;
}

export default function ScheduleScreen() {
  const colors = useColors();
  const { data, isLoading, isFetching, refetch, error } = useGetMySchedule();

  const days = data?.daysOfWeek ?? [];
  const todayIdx = new Date().getDay();
  const isWorkingToday = days.includes(todayIdx);

  return (
    <ScreenContainer>
      <ScreenHeader
        title="Schedule"
        subtitle={
          data
            ? isWorkingToday
              ? `Today (${DAY_LABELS[todayIdx]}): ${formatTime(data.startTime)} – ${formatTime(data.endTime)}`
              : `Today (${DAY_LABELS[todayIdx]}): not scheduled`
            : "Your weekly working hours"
        }
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isFetching} onRefresh={refetch} />}
      >
        {isLoading ? (
          <View style={styles.center}>
            <ActivityIndicator />
          </View>
        ) : error || !data ? (
          <View style={styles.center}>
            <Feather name="calendar" size={32} color={colors.mutedForeground} />
            <Text style={[styles.empty, { color: colors.mutedForeground }]}>
              No schedule has been set for you yet.
            </Text>
          </View>
        ) : (
          <>
            <View
              style={[
                styles.summaryCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <View style={styles.summaryRow}>
                <Feather name="clock" size={16} color={colors.primary} />
                <Text style={[styles.summaryText, { color: colors.foreground }]}>
                  {formatTime(data.startTime)} – {formatTime(data.endTime)}
                </Text>
              </View>
              <View style={styles.summaryRow}>
                <Feather name="target" size={16} color={colors.primary} />
                <Text style={[styles.summaryText, { color: colors.foreground }]}>
                  {data.expectedDailyHours} hrs/day
                </Text>
              </View>
              <View style={styles.summaryRow}>
                <Feather name="coffee" size={16} color={colors.primary} />
                <Text style={[styles.summaryText, { color: colors.foreground }]}>
                  {data.lunchMinutes} min lunch
                </Text>
              </View>
            </View>

            <View style={styles.daysRow}>
              {DAY_LABELS.map((label, idx) => {
                const active = days.includes(idx);
                const isToday = idx === todayIdx;
                return (
                  <View
                    key={label}
                    style={[
                      styles.dayChip,
                      {
                        backgroundColor: active ? colors.primary : colors.card,
                        borderColor: isToday
                          ? colors.foreground
                          : active
                            ? colors.primary
                            : colors.border,
                        borderWidth: isToday ? 2 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayLabel,
                        { color: active ? colors.primaryForeground : colors.mutedForeground },
                      ]}
                    >
                      {label}
                    </Text>
                    {isToday ? (
                      <Text
                        style={[
                          styles.todayPill,
                          { color: active ? colors.primaryForeground : colors.foreground },
                        ]}
                      >
                        Today
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </View>

            {!data.active ? (
              <Text style={[styles.empty, { color: colors.mutedForeground }]}>
                Your schedule is currently inactive.
              </Text>
            ) : null}
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, gap: 18 },
  center: { alignItems: "center", justifyContent: "center", padding: 40, gap: 12 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 14, textAlign: "center" },
  summaryCard: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 12 },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  summaryText: { fontFamily: "Inter_500Medium", fontSize: 15 },
  daysRow: { flexDirection: "row", justifyContent: "space-between", gap: 6 },
  dayChip: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
  },
  dayLabel: { fontFamily: "Inter_600SemiBold", fontSize: 12 },
  todayPill: { fontFamily: "Inter_500Medium", fontSize: 9, marginTop: 2 },
});
