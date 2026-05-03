import { Feather } from "@expo/vector-icons";
import { Link } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useListTickets, type Ticket } from "@workspace/api-client-react";

import { ScreenContainer, ScreenHeader } from "@/components/Screen";
import { useColors } from "@/hooks/useColors";

const FILTERS: Array<{ key: "mine" | "all" | "unassigned"; label: string }> = [
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
  { key: "all", label: "All" },
];

function priorityColor(priority: string, colors: ReturnType<typeof useColors>) {
  const p = priority?.toLowerCase();
  if (p === "urgent" || p === "critical" || p === "high") return colors.destructive;
  if (p === "medium") return "#f59e0b";
  return colors.mutedForeground;
}

function TicketRow({ ticket }: { ticket: Ticket }) {
  const colors = useColors();
  return (
    <Link href={{ pathname: "/ticket/[id]", params: { id: ticket.id } }} asChild>
      <Pressable
        style={({ pressed }) => [
          styles.row,
          { backgroundColor: colors.card, borderColor: colors.border, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <View style={styles.rowHeader}>
          <Text style={[styles.ticketNum, { color: colors.mutedForeground }]}>
            #{ticket.ticketNumber}
          </Text>
          <View
            style={[
              styles.priorityChip,
              { backgroundColor: priorityColor(ticket.priority, colors) + "22" },
            ]}
          >
            <Text style={[styles.priorityText, { color: priorityColor(ticket.priority, colors) }]}>
              {ticket.priority}
            </Text>
          </View>
        </View>
        <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={2}>
          {ticket.title}
        </Text>
        <View style={styles.metaRow}>
          <Feather name="briefcase" size={12} color={colors.mutedForeground} />
          <Text style={[styles.meta, { color: colors.mutedForeground }]} numberOfLines={1}>
            {ticket.clientName}
          </Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>•</Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>{ticket.status}</Text>
        </View>
      </Pressable>
    </Link>
  );
}

export default function TicketsScreen() {
  const colors = useColors();
  const [view, setView] = useState<"mine" | "all" | "unassigned">("mine");
  const { data, isLoading, isFetching, refetch } = useListTickets({ view });

  return (
    <ScreenContainer>
      <ScreenHeader title="Tickets" subtitle="Your assigned and team tickets" />
      <View style={styles.filterRow}>
        {FILTERS.map((f) => {
          const active = view === f.key;
          return (
            <Pressable
              key={f.key}
              onPress={() => setView(f.key)}
              style={[
                styles.filterChip,
                {
                  backgroundColor: active ? colors.primary : colors.card,
                  borderColor: active ? colors.primary : colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.filterText,
                  { color: active ? colors.primaryForeground : colors.foreground },
                ]}
              >
                {f.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <FlatList
          data={data ?? []}
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => <TicketRow ticket={item} />}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isFetching} onRefresh={refetch} />}
          scrollEnabled={(data?.length ?? 0) > 0}
          ListEmptyComponent={
            <View style={styles.center}>
              <Feather name="inbox" size={32} color={colors.mutedForeground} />
              <Text style={[styles.empty, { color: colors.mutedForeground }]}>
                No tickets in this view.
              </Text>
            </View>
          }
        />
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  filterRow: { flexDirection: "row", gap: 8, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 6 },
  filterChip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1 },
  filterText: { fontFamily: "Inter_500Medium", fontSize: 13 },
  list: { padding: 20, gap: 12, paddingTop: 12 },
  center: { padding: 40, alignItems: "center", justifyContent: "center", gap: 12 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 14, textAlign: "center" },
  row: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  rowHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  ticketNum: { fontFamily: "Inter_500Medium", fontSize: 12 },
  priorityChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  priorityText: { fontFamily: "Inter_600SemiBold", fontSize: 11, textTransform: "uppercase" },
  title: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { fontFamily: "Inter_400Regular", fontSize: 12 },
});
