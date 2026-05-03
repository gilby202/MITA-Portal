import { Feather } from "@expo/vector-icons";
import React, { useEffect, useRef } from "react";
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
  useListAnnouncements,
  useMarkAnnouncementRead,
  type Announcement,
} from "@workspace/api-client-react";

import { useColors } from "@/hooks/useColors";

function Card({ item, onMarkRead }: { item: Announcement; onMarkRead: (id: string) => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => !item.read && onMarkRead(item.id)}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: item.read ? colors.card : colors.accent,
          borderColor: colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.headerRow}>
        {item.pinned ? <Feather name="bookmark" size={14} color={colors.primary} /> : null}
        <Text
          style={[
            styles.title,
            {
              color: colors.foreground,
              fontFamily: item.read ? "Inter_500Medium" : "Inter_700Bold",
            },
          ]}
          numberOfLines={2}
        >
          {item.title}
        </Text>
        {!item.read ? (
          <View style={[styles.dot, { backgroundColor: colors.primary }]} />
        ) : null}
      </View>
      <Text style={[styles.body, { color: colors.foreground }]}>{item.body}</Text>
      <Text style={[styles.meta, { color: colors.mutedForeground }]}>
        {item.publishedByName} · {new Date(item.publishedAt).toLocaleDateString()}
      </Text>
    </Pressable>
  );
}

export default function AnnouncementsScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { data, isLoading, isFetching, refetch } = useListAnnouncements();
  const mark = useMarkAnnouncementRead();
  const seenRef = useRef<Set<string>>(new Set());

  const handleMark = (id: string) => {
    if (seenRef.current.has(id) || mark.isPending) return;
    seenRef.current.add(id);
    mark.mutate(
      { id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/announcements"] });
          queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
        },
        onError: () => {
          seenRef.current.delete(id);
        },
      },
    );
  };

  const visible = (data ?? []).filter((a) => !a.archived);

  useEffect(() => {
    // Auto-mark the first 5 unread as read on view (matches portal UX).
    visible
      .filter((a) => !a.read)
      .slice(0, 5)
      .forEach((a) => handleMark(a.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <FlatList
      data={visible}
      keyExtractor={(a) => a.id}
      renderItem={({ item }) => <Card item={item} onMarkRead={handleMark} />}
      contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={isFetching} onRefresh={refetch} />}
      style={{ backgroundColor: colors.background }}
      scrollEnabled={visible.length > 0}
      ListEmptyComponent={
        <View style={styles.center}>
          <Feather name="bell" size={32} color={colors.mutedForeground} />
          <Text style={[styles.empty, { color: colors.mutedForeground }]}>
            No announcements yet.
          </Text>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: 20, gap: 12 },
  center: { padding: 60, alignItems: "center", justifyContent: "center", gap: 12 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 14 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: 15 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  body: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 20 },
  meta: { fontFamily: "Inter_400Regular", fontSize: 12, marginTop: 4 },
});
