import { Feather } from "@expo/vector-icons";
import { Stack, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useQueryClient } from "@tanstack/react-query";
import {
  useAddTicketComment,
  useGetTicket,
  type ActivityItem,
} from "@workspace/api-client-react";

import { useColors } from "@/hooks/useColors";

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function CommentBubble({ item }: { item: ActivityItem }) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.comment,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      <View style={styles.commentHeader}>
        <Text style={[styles.commentAuthor, { color: colors.foreground }]}>
          {(item as { actorName?: string }).actorName ?? "User"}
        </Text>
        <Text style={[styles.commentTime, { color: colors.mutedForeground }]}>
          {formatDate((item as { createdAt?: string }).createdAt ?? "")}
        </Text>
      </View>
      <Text style={[styles.commentBody, { color: colors.foreground }]}>
        {(item as { body?: string; message?: string }).body ??
          (item as { message?: string }).message ??
          ""}
      </Text>
    </View>
  );
}

export default function TicketDetailScreen() {
  const colors = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { data, isLoading, refetch } = useGetTicket(id);
  const addComment = useAddTicketComment();
  const [draft, setDraft] = useState("");

  const handleSend = async () => {
    if (!draft.trim() || addComment.isPending) return;
    try {
      await addComment.mutateAsync({ id, data: { body: draft.trim() } });
      setDraft("");
      await queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}`] });
      refetch();
    } catch (e: unknown) {
      const message =
        (e as { data?: { message?: string } })?.data?.message ??
        (e as Error)?.message ??
        "Could not post comment";
      if (Platform.OS === "web") {
        if (typeof window !== "undefined") window.alert(`Couldn't post comment\n\n${message}`);
      } else {
        Alert.alert("Couldn't post comment", message);
      }
    }
  };

  if (isLoading || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: "Ticket" }} />
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior="padding"
      keyboardVerticalOffset={90}
    >
      <Stack.Screen options={{ title: `#${data.ticketNumber}` }} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <View style={styles.headerRow}>
          <Text style={[styles.ticketNum, { color: colors.mutedForeground }]}>
            #{data.ticketNumber}
          </Text>
          <View style={[styles.statusChip, { backgroundColor: colors.accent }]}>
            <Text style={[styles.statusText, { color: colors.accentForeground }]}>
              {data.status}
            </Text>
          </View>
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>{data.title}</Text>

        <View style={styles.metaRow}>
          <Feather name="briefcase" size={13} color={colors.mutedForeground} />
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>{data.clientName}</Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>•</Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>{data.priority}</Text>
        </View>

        {data.description ? (
          <View
            style={[
              styles.descCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.description, { color: colors.foreground }]}>
              {data.description}
            </Text>
          </View>
        ) : null}

        <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
          Comments ({data.comments?.length ?? 0})
        </Text>
        {(data.comments ?? []).length === 0 ? (
          <Text style={[styles.empty, { color: colors.mutedForeground }]}>
            No comments yet. Add the first below.
          </Text>
        ) : (
          (data.comments ?? []).map((c, i) => (
            <CommentBubble key={(c as { id?: string }).id ?? String(i)} item={c} />
          ))
        )}
      </ScrollView>

      <View
        style={[
          styles.inputBar,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Add a comment…"
          placeholderTextColor={colors.mutedForeground}
          style={[styles.input, { color: colors.foreground }]}
          multiline
        />
        <Pressable
          onPress={handleSend}
          disabled={!draft.trim() || addComment.isPending}
          style={({ pressed }) => [
            styles.sendBtn,
            {
              backgroundColor: colors.primary,
              opacity: !draft.trim() || addComment.isPending ? 0.5 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {addComment.isPending ? (
            <ActivityIndicator color={colors.primaryForeground} size="small" />
          ) : (
            <Feather name="send" size={18} color={colors.primaryForeground} />
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scroll: { padding: 20, gap: 14, paddingBottom: 40 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  ticketNum: { fontFamily: "Inter_500Medium", fontSize: 13 },
  statusChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusText: { fontFamily: "Inter_600SemiBold", fontSize: 11 },
  title: { fontFamily: "Inter_700Bold", fontSize: 20 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { fontFamily: "Inter_400Regular", fontSize: 13 },
  descCard: { borderWidth: 1, borderRadius: 12, padding: 14 },
  description: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 20 },
  sectionTitle: { fontFamily: "Inter_600SemiBold", fontSize: 15, marginTop: 8 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 13 },
  comment: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  commentHeader: { flexDirection: "row", justifyContent: "space-between" },
  commentAuthor: { fontFamily: "Inter_600SemiBold", fontSize: 13 },
  commentTime: { fontFamily: "Inter_400Regular", fontSize: 11 },
  commentBody: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 19 },
  inputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: "Inter_400Regular",
    fontSize: 15,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
