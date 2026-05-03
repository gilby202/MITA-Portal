import { Feather } from "@expo/vector-icons";
import React from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListNotifications,
  useMarkNotificationRead,
  type Notification,
} from "@workspace/api-client-react";

import { ScreenContainer, ScreenHeader } from "@/components/Screen";
import { useColors } from "@/hooks/useColors";

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}

function Row({ item }: { item: Notification }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const mark = useMarkNotificationRead();

  const handlePress = () => {
    if (item.read || mark.isPending) return;
    mark.mutate(
      { id: item.id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
          queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
        },
      },
    );
  };

  return (
    <Pressable
      onPress={handlePress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: item.read ? colors.card : colors.accent,
          borderColor: colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.dotCol}>
        {!item.read ? (
          <View style={[styles.dot, { backgroundColor: colors.primary }]} />
        ) : (
          <View style={styles.dotPlaceholder} />
        )}
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.titleRow}>
          <Text
            style={[
              styles.title,
              {
                color: colors.foreground,
                fontFamily: item.read ? "Inter_500Medium" : "Inter_600SemiBold",
              },
            ]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          <Text style={[styles.time, { color: colors.mutedForeground }]}>
            {timeAgo(item.createdAt)}
          </Text>
        </View>
        <Text style={[styles.body, { color: colors.mutedForeground }]} numberOfLines={3}>
          {item.body}
        </Text>
      </View>
    </Pressable>
  );
}

export default function NotificationsScreen() {
  const colors = useColors();
  const { data, isLoading, isFetching, refetch } = useListNotifications();

  return (
    <ScreenContainer>
      <ScreenHeader title="Inbox" subtitle="Your notifications" />
      {isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <FlatList
          data={data ?? []}
          keyExtractor={(n) => n.id}
          renderItem={({ item }) => <Row item={item} />}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isFetching} onRefresh={refetch} />}
          scrollEnabled={(data?.length ?? 0) > 0}
          ListEmptyComponent={
            <View style={styles.center}>
              <Feather name="bell-off" size={32} color={colors.mutedForeground} />
              <Text style={[styles.empty, { color: colors.mutedForeground }]}>
                You're all caught up.
              </Text>
            </View>
          }
        />
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  center: { padding: 40, alignItems: "center", justifyContent: "center", gap: 12 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 14 },
  list: { padding: 20, gap: 10, paddingTop: 12 },
  row: { borderWidth: 1, borderRadius: 12, padding: 14, flexDirection: "row", gap: 10 },
  dotCol: { width: 12, alignItems: "center", paddingTop: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotPlaceholder: { width: 8, height: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 14, flex: 1 },
  time: { fontFamily: "Inter_400Regular", fontSize: 11 },
  body: { fontFamily: "Inter_400Regular", fontSize: 13, lineHeight: 18 },
});
