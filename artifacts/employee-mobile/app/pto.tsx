import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreatePtoRequest,
  useListPtoRequests,
  type PtoRequest,
  type PtoRequestInput,
} from "@workspace/api-client-react";

import { useColors } from "@/hooks/useColors";

const TYPES: PtoRequestInput["type"][] = ["PTO", "Sick", "Unpaid", "Other"];

function isoDay(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function isValidDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime());
}

function statusColor(status: PtoRequest["status"], colors: ReturnType<typeof useColors>) {
  if (status === "Approved") return "#16a34a";
  if (status === "Denied") return colors.destructive;
  return "#f59e0b";
}

export default function PtoScreen() {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const requests = useListPtoRequests();
  const createMutation = useCreatePtoRequest();

  const today = isoDay(new Date());
  const [type, setType] = useState<PtoRequestInput["type"]>("PTO");
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  const valid =
    isValidDate(startDate) &&
    isValidDate(endDate) &&
    new Date(startDate) <= new Date(endDate);

  const handleSubmit = async () => {
    if (!valid || createMutation.isPending) return;
    setError(null);
    try {
      await createMutation.mutateAsync({
        data: { type, startDate, endDate, notes, clientToday: today },
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/pto-requests"] });
      requests.refetch();
      setNotes("");
      router.back();
    } catch (e: unknown) {
      const message =
        (e as { data?: { message?: string } })?.data?.message ??
        (e as Error)?.message ??
        "Could not submit request";
      setError(message);
    }
  };

  return (
    <KeyboardAwareScrollView
      contentContainerStyle={styles.scroll}
      style={{ backgroundColor: colors.background }}
      bottomOffset={24}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.foreground }]}>Type</Text>
        <View style={styles.typeRow}>
          {TYPES.map((t) => {
            const active = type === t;
            return (
              <Pressable
                key={t}
                onPress={() => setType(t)}
                style={[
                  styles.typeChip,
                  {
                    backgroundColor: active ? colors.primary : colors.background,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.typeText,
                    { color: active ? colors.primaryForeground : colors.foreground },
                  ]}
                >
                  {t}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.label, { color: colors.foreground }]}>Start date</Text>
        <TextInput
          value={startDate}
          onChangeText={setStartDate}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.mutedForeground}
          style={[styles.input, { color: colors.foreground, borderColor: colors.border }]}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <Text style={[styles.label, { color: colors.foreground }]}>End date</Text>
        <TextInput
          value={endDate}
          onChangeText={setEndDate}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.mutedForeground}
          style={[styles.input, { color: colors.foreground, borderColor: colors.border }]}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <Text style={[styles.label, { color: colors.foreground }]}>Notes (optional)</Text>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          placeholder="Add context for your manager"
          placeholderTextColor={colors.mutedForeground}
          style={[
            styles.input,
            styles.textarea,
            { color: colors.foreground, borderColor: colors.border },
          ]}
          multiline
        />

        {error ? (
          <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>
        ) : null}

        <Pressable
          onPress={handleSubmit}
          disabled={!valid || createMutation.isPending}
          style={({ pressed }) => [
            styles.submit,
            {
              backgroundColor: colors.primary,
              opacity: !valid || createMutation.isPending ? 0.5 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {createMutation.isPending ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={[styles.submitText, { color: colors.primaryForeground }]}>
              Submit request
            </Text>
          )}
        </Pressable>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Recent requests</Text>
      {requests.isLoading ? (
        <ActivityIndicator />
      ) : (requests.data ?? []).length === 0 ? (
        <View style={styles.center}>
          <Feather name="calendar" size={28} color={colors.mutedForeground} />
          <Text style={[styles.empty, { color: colors.mutedForeground }]}>
            No PTO requests yet.
          </Text>
        </View>
      ) : (
        (requests.data ?? []).slice(0, 8).map((r) => (
          <View
            key={r.id}
            style={[
              styles.requestRow,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.requestType, { color: colors.foreground }]}>{r.type}</Text>
              <Text style={[styles.requestDates, { color: colors.mutedForeground }]}>
                {r.startDate} → {r.endDate}
              </Text>
            </View>
            <View
              style={[styles.statusChip, { backgroundColor: statusColor(r.status, colors) + "22" }]}
            >
              <Text style={[styles.statusText, { color: statusColor(r.status, colors) }]}>
                {r.status}
              </Text>
            </View>
          </View>
        ))
      )}
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, gap: 18, paddingBottom: 60 },
  card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 10 },
  label: { fontFamily: "Inter_500Medium", fontSize: 13, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: "Inter_400Regular",
    fontSize: 15,
  },
  textarea: { minHeight: 70, textAlignVertical: "top" },
  typeRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  typeChip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1 },
  typeText: { fontFamily: "Inter_500Medium", fontSize: 13 },
  submit: { paddingVertical: 14, borderRadius: 10, alignItems: "center", marginTop: 8 },
  submitText: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
  error: { fontFamily: "Inter_500Medium", fontSize: 13 },
  sectionTitle: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
  center: { padding: 30, alignItems: "center", gap: 10 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 13 },
  requestRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  requestType: { fontFamily: "Inter_600SemiBold", fontSize: 14 },
  requestDates: { fontFamily: "Inter_400Regular", fontSize: 12, marginTop: 2 },
  statusChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusText: { fontFamily: "Inter_600SemiBold", fontSize: 11 },
});
