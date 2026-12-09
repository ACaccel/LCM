import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { isApiError, setUnauthorizedHandler } from "./api/client";
import { qk } from "./api/queries";
import { ToastProvider } from "./components/toast";
import { Spinner } from "./components/ui";
import { Moved, movedPages } from "./layout/redirects";
import { RequireAuth } from "./layout/require-auth";
import { RouteError } from "./layout/route-error";
import { LoginPage } from "./pages/login";
import { NotFoundPage } from "./pages/not-found";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The event stream keeps caches current; staleTime only bounds how long
      // a page may show data from before a missed event.
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, error) => !(isApiError(error) && error.status >= 400 && error.status < 500) && count < 2,
    },
  },
});

setUnauthorizedHandler(() => {
  void queryClient.resetQueries({ queryKey: qk.me() });
});

const lazyPage = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => ({
  lazy: async () => ({ Component: (await load())[name] }),
});

const router = createBrowserRouter([
  { path: "/login", Component: LoginPage, ErrorBoundary: RouteError, HydrateFallback: Spinner },
  {
    path: "/",
    Component: RequireAuth,
    ErrorBoundary: RouteError,
    HydrateFallback: Spinner,
    children: [
      { index: true, ...lazyPage(() => import("./pages/overview"), "OverviewPage") },
      { path: "resources", ...lazyPage(() => import("./pages/resources"), "ResourcesPage") },
      { path: "resources/:name/:tab?", ...lazyPage(() => import("./pages/resource-detail"), "ResourceDetailPage") },
      { path: "topology", ...lazyPage(() => import("./pages/topology"), "TopologyPage") },
      { path: "security/:tab?", ...lazyPage(() => import("./pages/security"), "SecurityPage") },
      { path: "automation/:tab?", ...lazyPage(() => import("./pages/automation"), "AutomationPage") },
      { path: "automation/policies/:name", ...lazyPage(() => import("./pages/policy-editor"), "PolicyEditorPage") },
      { path: "automation/runs/:id", ...lazyPage(() => import("./pages/run-detail"), "RunDetailPage") },
      { path: "history/:tab?", ...lazyPage(() => import("./pages/history"), "HistoryPage") },
      ...movedPages.map((m) => ({ path: m.path, element: <Moved to={m.to} /> })),
      { path: "settings/:tab?", ...lazyPage(() => import("./pages/settings"), "SettingsPage") },
      { path: "*", Component: NotFoundPage },
    ],
  },
]);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  );
}
