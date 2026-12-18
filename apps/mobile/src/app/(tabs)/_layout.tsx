import { Tabs } from "expo-router";
import { Text, View } from "react-native";
import { useSession } from "../../implementation/session.tsx";
import { colors } from "../../implementation/colors.ts";

export default function TabsLayout() {
  const { workspace } = useSession();
  if (!workspace) return null;
  return (
    <Tabs
      key={workspace.id}
      screenOptions={{
        headerTitle: ({ children }) => (
          <View style={{ alignItems: "center" }}>
            <Text style={{ fontSize: 17, fontWeight: "600", color: colors.text }}>{children}</Text>
            <Text numberOfLines={1} style={{ fontSize: 13, color: colors.secondaryText }}>
              {workspace.email || workspace.userId} · {workspace.slug}
            </Text>
          </View>
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: "Scheduled approvals", tabBarLabel: "Approvals" }}
      />
      <Tabs.Screen name="apps" options={{ title: "Apps" }} />
      <Tabs.Screen name="accounts" options={{ title: "Accounts" }} />
    </Tabs>
  );
}
