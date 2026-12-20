import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Effect } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { appPage, approveAppSignIn } from "../../implementation/api.ts";
import { navigation } from "../../implementation/app-page.ts";
import { Placeholder } from "../../implementation/placeholder.tsx";
import { appDestination, type Workspace } from "../../implementation/identities.ts";
import { useSession } from "../../implementation/session.tsx";
import { useCloud } from "../../implementation/use-cloud.ts";

export default function AppPageScreen() {
  const { app, grant } = useLocalSearchParams<{ app: string; grant?: string }>();
  const { workspace } = useSession();
  if (!workspace || !appDestination(workspace, grant, app)) return <Redirect href="/" />;
  return <AppPage key={`${workspace.id}/${app}`} app={app} workspace={workspace} />;
}

const AppPage = ({ app, workspace }: { readonly app: string; readonly workspace: Workspace }) => {
  const read = useCallback((workspace: Workspace) => appPage(workspace, app), [app]);
  const { loaded, refresh } = useCloud(read);
  if (loaded.kind !== "ready")
    return (
      <Placeholder
        loading={loaded.kind === "loading"}
        onRetry={() => void refresh()}
        message="This app has no page to open."
      />
    );
  return <AppWebView workspace={workspace} name={loaded.value.name} url={loaded.value.url} />;
};

type Problem = "sign-in" | "load";

const AppWebView = ({
  workspace,
  name,
  url,
}: {
  readonly workspace: Workspace;
  readonly name: string;
  readonly url: string;
}) => {
  const { expired } = useSession();
  const home = useMemo(() => new URL(url), [url]);
  const [source, setSource] = useState({ uri: url });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const follow = useCallback(
    (target: string) => {
      const next = navigation(target, home);
      switch (next.kind) {
        case "load":
          return true;
        case "blocked":
          return false;
        case "outside":
          void WebBrowser.openBrowserAsync(next.url);
          return false;
        case "sign-in-failed":
          setProblem("sign-in");
          return false;
        case "sign-in":
          if (!open.current) return false;
          void Effect.runPromise(
            approveAppSignIn(workspace, next.request).pipe(
              Effect.map((location) => ({ kind: "approved", location }) as const),
              Effect.catchTag("SignedOut", () => Effect.succeed({ kind: "signed-out" } as const)),
              Effect.catchCause(() => Effect.succeed({ kind: "failed" } as const)),
            ),
          ).then((outcome) => {
            if (!open.current) return;
            if (outcome.kind === "approved")
              setSource({ uri: `${outcome.location}${next.fragment}` });
            else if (outcome.kind === "signed-out") expired(workspace.id);
            else setProblem("sign-in");
          });
          return false;
      }
    },
    [home, workspace, expired],
  );

  const retry = useCallback(() => {
    setProblem(null);
    setSource({ uri: url });
    setAttempt((value) => value + 1);
  }, [url]);

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: name }} />
      {problem === null ? (
        <WebView
          key={attempt}
          source={source}
          incognito
          originWhitelist={["https://*", "http://*", "about:*"]}
          onShouldStartLoadWithRequest={(request) =>
            request.isTopFrame ? follow(request.url) : true
          }
          onOpenWindow={({ nativeEvent }) => {
            if (follow(nativeEvent.targetUrl)) setSource({ uri: nativeEvent.targetUrl });
          }}
          allowsBackForwardNavigationGestures
          pullToRefreshEnabled
          startInLoadingState
          renderLoading={() => <Placeholder loading onRetry={retry} />}
          onError={() => setProblem("load")}
        />
      ) : (
        <Placeholder
          loading={false}
          onRetry={retry}
          message={
            problem === "sign-in"
              ? "Executor couldn't sign you in to this app."
              : "This app's page didn't load."
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
